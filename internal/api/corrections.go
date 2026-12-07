package api

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"buylens/internal/mechanism/engine"
	"buylens/internal/mechanism/store"
)

// A missing pointer leaves the fact alone. An empty money field clears an observation.
type factChanges struct {
	Listed    *string                `json:"listed"`
	Observed  *string                `json:"observed"`
	Partner   *string                `json:"partner"`
	Refund    *bool                  `json:"refund_evidence"`
	Freight   *string                `json:"freight"`
	SevenDay  *string                `json:"seven_day"`
	Materials []engine.MaterialEntry `json:"materials"`
	Sizes     []engine.SizeRow       `json:"sizes"`
	Flat      *string                `json:"flat_lay"`
}

func moneyField(raw string) (float64, error) {
	if raw == "" {
		return 0, nil
	}
	whole, fraction, _ := strings.Cut(raw, ".")
	if len(whole) == 0 || len(whole) > 8 || len(fraction) > 2 || strings.Trim(whole+fraction, "0123456789") != "" {
		return 0, errors.New("金额请填写到分，例如 169.90")
	}
	cents, err := strconv.ParseInt(whole+(fraction + "00")[:2], 10, 64)
	if err != nil {
		return 0, errors.New("金额格式有误")
	}
	// Existing extraction files store yuan. All discounts and totals use engine integer cents.
	return strconv.ParseFloat(fmt.Sprintf("%d.%02d", cents/100, cents%100), 64)
}

func (c factChanges) apply(p *engine.ExtractedProduct) error {
	if c.Listed != nil {
		v, e := moneyField(*c.Listed)
		if e != nil {
			return e
		}
		p.Pricing.ListedPriceYuan = v
	}
	if c.Observed != nil {
		v, e := moneyField(*c.Observed)
		if e != nil {
			return e
		}
		p.Pricing.PlatformObservedTotalYuan = nil
		p.Pricing.QuoteStage = engine.QuoteStageUnknown
		if *c.Observed != "" {
			p.Pricing.PlatformObservedTotalYuan = &v
			p.Pricing.QuoteStage = engine.QuoteStageCheckoutPreview
		}
	}
	if c.Partner != nil {
		v, e := moneyField(*c.Partner)
		if e != nil {
			return e
		}
		p.Pricing.BasketOtherItemsYuan = v
		p.Pricing.HasRealBasket = v > 0
	}
	if c.Refund != nil {
		p.Pricing.HasRefundEvidence = *c.Refund
	}
	for _, field := range []struct {
		input  *string
		target **bool
	}{{c.Freight, &p.ReturnPolicy.FreightInsurance}, {c.SevenDay, &p.ReturnPolicy.SevenDayReturn}} {
		if field.input == nil {
			continue
		}
		switch *field.input {
		case "unknown":
			*field.target = nil
		case "yes", "no":
			v := *field.input == "yes"
			*field.target = &v
		default:
			return errors.New("请选择有、没有或不清楚")
		}
	}
	if c.Materials != nil {
		sums := map[string]float64{}
		for i, m := range c.Materials {
			switch m.Part {
			case "shell", "lining", "trim", "filling", "upper", "unknown", "":
			default:
				return errors.New("请选择成分所在部位")
			}
			if strings.TrimSpace(m.Name) == "" || m.Percent <= 0 || m.Percent > 100 {
				return errors.New("请填写标签上的材质名称和百分比（大于 0，最多 100）")
			}
			sums[m.Part] += m.Percent
			if m.Part != "" && m.Part != "unknown" && sums[m.Part] > 100.001 {
				return errors.New("同一部位的成分合计超过了 100%")
			}
			c.Materials[i].RawText = ""
		}
		p.Composition.Items = c.Materials
		p.Composition.SourceNote = "买家按标签核对"
		p.Composition.Confidence = "high"
		if len(c.Materials) == 0 {
			p.Composition.Confidence = "missing"
		}
	}
	if c.Sizes != nil {
		seen := map[string]bool{}
		for _, r := range c.Sizes {
			if strings.TrimSpace(r.Size) == "" || seen[r.Size] {
				return errors.New("每一行都需要独立的尺码名称")
			}
			seen[r.Size] = true
			hasValue := false
			for _, v := range []*float64{r.ThighWidthCM, r.LegOpeningCM, r.LengthCM, r.WaistCM, r.HipCM, r.ChestWidthCM, r.ShoulderCM, r.FootLengthMM} {
				if v != nil {
					hasValue = true
					if *v <= 0 || *v > 1000 {
						return errors.New("尺码尺寸超出范围，请检查单位")
					}
				}
			}
			if !hasValue && len(r.RecommendedWeightKG) == 0 {
				return errors.New("请至少填一项尺码尺寸")
			}
		}
		p.SizeChart.Rows = c.Sizes
		p.SizeChart.SourceNote = "买家按尺码表核对"
		p.SizeChart.Confidence = "high"
		if len(c.Sizes) == 0 {
			p.SizeChart.Confidence = "missing"
		}
	}
	if c.Flat != nil {
		switch *c.Flat {
		case "unknown":
			p.SizeChart.IsFlatLay = nil
		case "flat", "round":
			v := *c.Flat == "flat"
			p.SizeChart.IsFlatLay = &v
		default:
			return errors.New("请选择平铺或整圈")
		}
	}
	return nil
}

func (s *Server) handleCorrection(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Changes  json.RawMessage `json:"changes"`
		Save     bool            `json:"save"`
		Revision time.Time       `json:"revision"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 128<<10))
	dec.DisallowUnknownFields()
	if dec.Decode(&req) != nil || dec.Decode(new(any)) != io.EOF {
		writeError(w, 400, "BAD_FACTS", "请检查输入内容", "")
		return
	}
	s.editMu.Lock()
	defer s.editMu.Unlock()
	run, err := s.store.GetRun(r.PathValue("id"))
	if err != nil {
		writeError(w, 404, "NOT_FOUND", "找不到这件商品", "")
		return
	}
	if run.Status != store.StatusCompleted || run.Extracted == nil {
		writeError(w, 409, "NO_FACTS", "请先完成一次商品识别", "")
		return
	}
	if !req.Revision.Equal(run.UpdatedAt) {
		writeError(w, 409, "STALE", "商品已更新，请重新打开核对表", "")
		return
	}
	product := *run.Extracted
	var changes factChanges
	cd := json.NewDecoder(bytes.NewReader(req.Changes))
	cd.DisallowUnknownFields()
	if cd.Decode(&changes) != nil || len(req.Changes) == 0 || req.Changes[0] != '{' {
		writeError(w, 400, "BAD_FACTS", "请检查要核对的字段", "")
		return
	}
	if err := changes.apply(&product); err != nil {
		writeError(w, 400, "BAD_FACTS", err.Error(), "")
		return
	}
	doc, err := s.cfg.GetProfile(run.ProfileID)
	if err != nil {
		writeError(w, 409, "PROFILE_GONE", "请先为商品选择现有家人", "")
		return
	}
	rules, _ := s.cfg.GlobalRules()
	report := engine.Evaluate(product, rules, doc.Profile)
	run.Extracted = &product
	run.Report = &report
	previousMembers := run.MemberReports
	run.MemberReports = map[string]engine.AuditReport{run.ProfileID: report}
	if req.Save {
		for id := range previousMembers {
			if id == run.ProfileID {
				continue
			}
			if other, err := s.cfg.GetProfile(id); err == nil {
				run.MemberReports[id] = engine.Evaluate(product, rules, other.Profile)
			}
		}
		// Use a new map so a preview or failed disk write cannot change the store.
		fields := make(map[string]json.RawMessage, len(run.ManualFacts))
		for k, v := range run.ManualFacts {
			fields[k] = v
		}
		var patch map[string]json.RawMessage
		if err := json.Unmarshal(req.Changes, &patch); err != nil {
			writeError(w, 400, "BAD_FACTS", "输入格式有误", "")
			return
		}
		for k, v := range patch {
			if string(v) != "null" {
				fields[k] = v
			}
		}
		run.ManualFacts = fields
		run.Stages = append(append([]store.StageEvent(nil), run.Stages...), store.StageEvent{Stage: store.StatusCompleted, At: time.Now(), Message: "买家已核对商品信息"})
		if err := s.store.SaveRun(run); err != nil {
			writeError(w, 500, "SAVE_FAILED", "保存失败，请重试", "")
			return
		}
		run, _ = s.store.GetRun(run.ID)
	}
	writeJSON(w, http.StatusOK, map[string]any{"run": run})
}

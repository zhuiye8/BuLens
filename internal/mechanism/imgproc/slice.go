package imgproc

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"image"
	_ "image/gif"
	"image/jpeg"
	_ "image/png"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
)

// ImageRole defines capture priority so size charts, wash labels, promo popups, and manual
// user-drawn region crops ALWAYS reserve slice budget before tall generic model photos.
type ImageRole string

const (
	RoleRegionCrop ImageRole = "region_crop" // priority 0 (highest)
	RoleTag        ImageRole = "tag"         // priority 1 (wash label / composition)
	RoleSizeChart  ImageRole = "size_chart"  // priority 2
	RolePromo      ImageRole = "promo"       // priority 3 (promo popup / checkout preview)
	RoleVisibleTab ImageRole = "visible_tab" // priority 4
	RoleDetail     ImageRole = "detail"      // priority 5 (lowest: generic detail images)
)

func NormalizeRole(r string) ImageRole {
	switch strings.ToLower(strings.TrimSpace(r)) {
	case "region_crop", "crop":
		return RoleRegionCrop
	case "tag", "label", "wash_label", "composition":
		return RoleTag
	case "size_chart", "size":
		return RoleSizeChart
	case "promo", "price", "checkout", "cart":
		return RolePromo
	case "visible_tab", "screenshot":
		return RoleVisibleTab
	default:
		return RoleDetail
	}
}

func roleRank(r ImageRole) int {
	switch r {
	case RoleRegionCrop:
		return 0
	case RoleTag:
		return 1
	case RoleSizeChart:
		return 2
	case RolePromo:
		return 3
	case RoleVisibleTab:
		return 4
	default:
		return 5
	}
}

// RawImage represents an input image uploaded from the Web UI or Chrome/Edge extension.
type RawImage struct {
	Name string
	Role ImageRole
	Data []byte
}

// Options tunes deduplication, resizing, and vertical overlapping slicing for tall detail sheets.
type Options struct {
	MaxWidth       int // default 1280
	SliceThreshold int // default 1600 (heights above this get sliced)
	SliceHeight    int // default 1400
	Overlap        int // default 180 (prevents splitting a size-chart row or wash-label in half)
	MaxSlices      int // default 16
	MinDimension   int // default 60 (keeps tight cropped wash-labels/tags while dropping UI icons)
	JPEGQuality    int // default 88
	StartIndex     int // offset when appending supplemental screenshots
}

func DefaultOptions() Options {
	return Options{
		MaxWidth:       1280,
		SliceThreshold: 1600,
		SliceHeight:    1400,
		Overlap:        180,
		MaxSlices:      16,
		MinDimension:   60,
		JPEGQuality:    88,
	}
}

// ProcessedSlice describes one normalized JPEG slice staged on disk.
type ProcessedSlice struct {
	Index      int       `json:"index"`
	Filename   string    `json:"filename"`
	Path       string    `json:"-"`
	SourceName string    `json:"source_name"`
	Role       ImageRole `json:"role,omitempty"`
	Width      int       `json:"width"`
	Height     int       `json:"height"`
	YStart     int       `json:"y_start"`
	YEnd       int       `json:"y_end"`
	SHA256     string    `json:"sha256"`
	SizeBytes  int       `json:"size_bytes"`
}

// Stats summarizes ingestion filtering for high-information-scent UI progress reporting.
type Stats struct {
	InputCount      int `json:"input_count"`
	DecodedCount    int `json:"decoded_count"`
	SkippedTiny     int `json:"skipped_tiny"`
	SkippedDupes    int `json:"skipped_dupes"`
	SkippedAVIF     int `json:"skipped_avif"`
	SkippedInvalid  int `json:"skipped_invalid"`
	OutputSlices    int `json:"output_slices"`
	TruncatedSlices int `json:"truncated_slices"`
}

// ProcessImages prioritizes tag/size_chart/promo/region_crop images first, decodes JPEG/PNG/WebP/GIF,
// deduplicates via SHA-256, scales width <= MaxWidth, slices tall sheets with overlap,
// and saves clean JPEG files into outDir.
func ProcessImages(inputs []RawImage, outDir string, opts Options) ([]ProcessedSlice, Stats, error) {
	def := DefaultOptions()
	if opts.MaxWidth <= 0 {
		opts.MaxWidth = def.MaxWidth
	}
	if opts.SliceThreshold <= 0 {
		opts.SliceThreshold = def.SliceThreshold
	}
	if opts.SliceHeight <= 0 {
		opts.SliceHeight = def.SliceHeight
	}
	if opts.Overlap < 0 || opts.Overlap >= opts.SliceHeight {
		opts.Overlap = def.Overlap
	}
	if opts.MaxSlices <= 0 {
		opts.MaxSlices = def.MaxSlices
	}
	if opts.MinDimension < 0 {
		opts.MinDimension = def.MinDimension
	}
	if opts.JPEGQuality <= 0 || opts.JPEGQuality > 100 {
		opts.JPEGQuality = def.JPEGQuality
	}

	if err := os.MkdirAll(outDir, 0o755); err != nil {
		return nil, Stats{}, fmt.Errorf("create slice dir: %w", err)
	}

	// Stable priority sort: region_crop -> tag -> size_chart -> promo -> visible_tab -> detail.
	ordered := make([]RawImage, len(inputs))
	copy(ordered, inputs)
	for i := range ordered {
		if ordered[i].Role == "" {
			ordered[i].Role = inferRoleFromName(ordered[i].Name)
		} else {
			ordered[i].Role = NormalizeRole(string(ordered[i].Role))
		}
	}
	sort.SliceStable(ordered, func(i, j int) bool {
		return roleRank(ordered[i].Role) < roleRank(ordered[j].Role)
	})

	stats := Stats{InputCount: len(ordered)}
	seenHashes := make(map[string]bool)
	out := make([]ProcessedSlice, 0)
	nextIdx := opts.StartIndex

	for i, raw := range ordered {
		if len(raw.Data) == 0 {
			stats.SkippedInvalid++
			continue
		}
		sum := sha256.Sum256(raw.Data)
		rawHash := hex.EncodeToString(sum[:])
		if seenHashes[rawHash] {
			stats.SkippedDupes++
			continue
		}
		seenHashes[rawHash] = true

		if looksLikeAVIF(raw.Data) {
			stats.SkippedAVIF++
			continue
		}

		img, _, err := image.Decode(bytes.NewReader(raw.Data))
		if err != nil {
			stats.SkippedInvalid++
			continue
		}
		bounds := img.Bounds()
		w, h := bounds.Dx(), bounds.Dy()
		// Allow tighter dimensions for manual region crops & tags.
		minDim := opts.MinDimension
		if raw.Role == RoleRegionCrop || raw.Role == RoleTag {
			minDim = min(minDim, 32)
		}
		if w < minDim || h < minDim {
			stats.SkippedTiny++
			continue
		}
		stats.DecodedCount++

		if w > opts.MaxWidth {
			newH := max(1, int(float64(h)*float64(opts.MaxWidth)/float64(w)))
			img = resizeImage(img, opts.MaxWidth, newH)
			bounds = img.Bounds()
			w, h = bounds.Dx(), bounds.Dy()
		}

		srcName := raw.Name
		if srcName == "" {
			srcName = fmt.Sprintf("image_%02d", i+1)
		}

		windows := computeSliceWindows(h, opts.SliceThreshold, opts.SliceHeight, opts.Overlap)
		for _, win := range windows {
			if len(out) >= opts.MaxSlices {
				stats.TruncatedSlices++
				continue
			}
			crop := cropToRGBA(img, image.Rect(bounds.Min.X, bounds.Min.Y+win[0], bounds.Min.X+w, bounds.Min.Y+win[1]))
			var buf bytes.Buffer
			if err := jpeg.Encode(&buf, crop, &jpeg.Options{Quality: opts.JPEGQuality}); err != nil {
				return out, stats, fmt.Errorf("encode slice: %w", err)
			}
			jpegBytes := buf.Bytes()
			sSum := sha256.Sum256(jpegBytes)
			sHash := hex.EncodeToString(sSum[:16])

			filename := fmt.Sprintf("slice_%02d.jpg", nextIdx)
			fullPath := filepath.Join(outDir, filename)
			if err := os.WriteFile(fullPath, jpegBytes, 0o644); err != nil {
				return out, stats, fmt.Errorf("write slice %s: %w", filename, err)
			}
			out = append(out, ProcessedSlice{
				Index:      nextIdx,
				Filename:   filename,
				Path:       fullPath,
				SourceName: srcName,
				Role:       raw.Role,
				Width:      w,
				Height:     win[1] - win[0],
				YStart:     win[0],
				YEnd:       win[1],
				SHA256:     sHash,
				SizeBytes:  len(jpegBytes),
			})
			nextIdx++
		}
	}

	stats.OutputSlices = len(out)
	return out, stats, nil
}

// looksLikeAVIF detects ISO-BMFF AVIF headers ("ftypavif" / "ftypavis") so we report an explicit
// hint when someone drops a raw .avif file instead of using browser OffscreenCanvas conversion.
func looksLikeAVIF(data []byte) bool {
	if len(data) < 12 {
		return false
	}
	if string(data[4:8]) != "ftyp" {
		return false
	}
	brand := string(data[8:12])
	return brand == "avif" || brand == "avis"
}

func inferRoleFromName(name string) ImageRole {
	low := strings.ToLower(name)
	switch {
	case strings.Contains(low, "crop") || strings.Contains(low, "region"):
		return RoleRegionCrop
	case strings.Contains(low, "tag") || strings.Contains(low, "label") || strings.Contains(low, "洗标") || strings.Contains(low, "成分"):
		return RoleTag
	case strings.Contains(low, "size") || strings.Contains(low, "尺码"):
		return RoleSizeChart
	case strings.Contains(low, "promo") || strings.Contains(low, "checkout") || strings.Contains(low, "优惠") || strings.Contains(low, "结算"):
		return RolePromo
	case strings.Contains(low, "visible_tab"):
		return RoleVisibleTab
	default:
		return RoleDetail
	}
}

func computeSliceWindows(height, threshold, sliceH, overlap int) [][2]int {
	if height <= threshold || height <= sliceH {
		return [][2]int{{0, height}}
	}
	step := sliceH - overlap
	if step <= 0 {
		step = sliceH
	}
	var wins [][2]int
	for y := 0; y < height; y += step {
		end := min(height, y+sliceH)
		wins = append(wins, [2]int{y, end})
		if end >= height {
			break
		}
	}
	return wins
}

func resizeImage(src image.Image, dstW, dstH int) *image.RGBA {
	dst := image.NewRGBA(image.Rect(0, 0, dstW, dstH))
	draw.BiLinear.Scale(dst, dst.Bounds(), src, src.Bounds(), draw.Over, nil)
	return dst
}

func cropToRGBA(src image.Image, rect image.Rectangle) *image.RGBA {
	dst := image.NewRGBA(image.Rect(0, 0, rect.Dx(), rect.Dy()))
	draw.Draw(dst, dst.Bounds(), image.White, image.Point{}, draw.Src)
	draw.Draw(dst, dst.Bounds(), src, rect.Min, draw.Over)
	return dst
}

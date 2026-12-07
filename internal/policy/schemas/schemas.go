package schemas

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"github.com/santhosh-tekuri/jsonschema/v5"
)

//go:embed extracted_product.schema.json
var ExtractedProduct string

//go:embed buyer_note.schema.json
var BuyerNote string

//go:embed profile_draft.schema.json
var ProfileDraft string

//go:embed discovery_plan.schema.json
var DiscoveryPlan string

//go:embed checklist_draft.schema.json
var ChecklistDraft string

//go:embed triage_batch.schema.json
var TriageBatch string

// Embedded contracts contain only local definitions and compile once at startup.
var contracts = map[string]*jsonschema.Schema{
	"extracted_product": jsonschema.MustCompileString("extracted_product.json", ExtractedProduct),
	"profile_draft":     jsonschema.MustCompileString("profile_draft.json", ProfileDraft),
	"buyer_note":        jsonschema.MustCompileString("buyer_note.json", BuyerNote),
	"discovery_plan":    jsonschema.MustCompileString("discovery_plan.json", DiscoveryPlan),
	"checklist_draft":   jsonschema.MustCompileString("checklist_draft.json", ChecklistDraft),
	"triage_batch":      jsonschema.MustCompileString("triage_batch.json", TriageBatch),
}

func Decode(name string, data []byte, dest any) error {
	contract, ok := contracts[name]
	if !ok {
		return fmt.Errorf("unknown output contract %q", name)
	}
	var value any
	if err := json.Unmarshal(data, &value); err != nil {
		return err
	}
	if err := contract.Validate(value); err != nil {
		return err
	}
	return json.Unmarshal(data, dest)
}

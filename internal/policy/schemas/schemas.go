package schemas

import _ "embed"

//go:embed extracted_product.schema.json
var ExtractedProduct string

//go:embed buyer_note.schema.json
var BuyerNote string

//go:embed profile_draft.schema.json
var ProfileDraft string

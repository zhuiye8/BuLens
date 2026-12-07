package prompts

import _ "embed"

const Version = "2026.12.v4"

// Static system prompts placed strictly at prefix positions for automatic prompt caching.

//go:embed extract_system.txt
var ExtractSystem string

//go:embed buyer_note_system.txt
var BuyerNoteSystem string

//go:embed profile_edit_system.txt
var ProfileEditSystem string

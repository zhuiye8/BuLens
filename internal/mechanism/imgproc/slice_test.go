package imgproc_test

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"testing"

	"buylens/internal/mechanism/imgproc"
)

func makePNG(t *testing.T, w, h int, c color.RGBA) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y += 8 {
		for x := 0; x < w; x += 8 {
			img.SetRGBA(x, y, c)
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("encode png: %v", err)
	}
	return buf.Bytes()
}

func TestProcessImagesTallSliceDedupeAndTinyFilter(t *testing.T) {
	tall := makePNG(t, 800, 3800, color.RGBA{R: 40, G: 80, B: 120, A: 255})
	tiny := makePNG(t, 32, 32, color.RGBA{R: 200, G: 0, B: 0, A: 255})

	outDir := t.TempDir()
	slices, stats, err := imgproc.ProcessImages([]imgproc.RawImage{
		{Name: "detail_long.png", Data: tall},
		{Name: "detail_long_dup.png", Data: tall}, // exact duplicate -> dropped
		{Name: "icon.png", Data: tiny},            // tiny icon -> dropped
		{Name: "broken.png", Data: []byte("not-an-image")},
	}, outDir, imgproc.DefaultOptions())
	if err != nil {
		t.Fatalf("ProcessImages: %v", err)
	}
	if len(slices) < 3 {
		t.Fatalf("expected >= 3 overlapping slices for 3800px tall image, got %d", len(slices))
	}
	if stats.SkippedDupes != 1 || stats.SkippedTiny != 1 || stats.SkippedInvalid != 1 {
		t.Fatalf("unexpected stats: %+v", stats)
	}
	// Verify vertical overlap between consecutive slices (180px default).
	for i := 1; i < len(slices); i++ {
		overlap := slices[i-1].YEnd - slices[i].YStart
		if overlap != 180 {
			t.Errorf("slice %d->%d overlap = %d, want 180", i-1, i, overlap)
		}
	}
	if slices[len(slices)-1].YEnd != 3800 {
		t.Errorf("last slice YEnd = %d, want 3800", slices[len(slices)-1].YEnd)
	}
}

func TestProcessImagesPriorityAndAVIFDetection(t *testing.T) {
	modelPhoto := makePNG(t, 400, 3800, color.RGBA{R: 10, G: 10, B: 10, A: 255})
	washTag := makePNG(t, 300, 200, color.RGBA{R: 220, G: 220, B: 220, A: 255})
	sizeCrop := makePNG(t, 320, 240, color.RGBA{R: 120, G: 180, B: 120, A: 255})
	fakeAVIF := []byte{0x00, 0x00, 0x00, 0x1c, 'f', 't', 'y', 'p', 'a', 'v', 'i', 'f', 0x00, 0x00}

	opts := imgproc.DefaultOptions()
	opts.MaxSlices = 3
	slices, stats, err := imgproc.ProcessImages([]imgproc.RawImage{
		{Name: "model_tall.png", Role: imgproc.RoleDetail, Data: modelPhoto},
		{Name: "wash_label.png", Role: imgproc.RoleTag, Data: washTag},
		{Name: "user_crop.png", Role: imgproc.RoleRegionCrop, Data: sizeCrop},
		{Name: "cdn_photo.avif", Role: imgproc.RoleDetail, Data: fakeAVIF},
	}, t.TempDir(), opts)
	if err != nil {
		t.Fatalf("ProcessImages: %v", err)
	}
	if stats.SkippedAVIF != 1 {
		t.Fatalf("expected SkippedAVIF=1, got %+v", stats)
	}
	if len(slices) != 3 {
		t.Fatalf("expected 3 slices, got %d", len(slices))
	}
	// Verify region_crop and tag reserved budget BEFORE tall generic model photo!
	if slices[0].Role != imgproc.RoleRegionCrop || slices[1].Role != imgproc.RoleTag || slices[2].Role != imgproc.RoleDetail {
		t.Fatalf("wrong priority ordering: got [%s, %s, %s]", slices[0].Role, slices[1].Role, slices[2].Role)
	}
	if stats.TruncatedSlices == 0 {
		t.Fatalf("expected generic tall model photo tail slices to be truncated, stats=%+v", stats)
	}
}

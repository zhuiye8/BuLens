package store

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"time"
)

// SaveJSONItem atomically stores an arbitrary JSON document under data/<bucket>/<id>.json.
// Keeps mechanism/store decoupled from policy packages like policy/discovery.
func (s *Store) SaveJSONItem(bucket, id string, v any) error {
	dir := filepath.Join(s.rootDir, sanitizeID(bucket))
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	data, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".item-*")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		return err
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	if err := os.Rename(tmpPath, filepath.Join(dir, sanitizeID(id)+".json")); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	return nil
}

// GetJSONItem reads one JSON document from data/<bucket>/<id>.json.
func (s *Store) GetJSONItem(bucket, id string, dest any) error {
	p := filepath.Join(s.rootDir, sanitizeID(bucket), sanitizeID(id)+".json")
	b, err := os.ReadFile(p)
	if err != nil {
		return ErrNotFound
	}
	return json.Unmarshal(b, dest)
}

// ListJSONItems returns all raw JSON documents in data/<bucket>/ sorted newest-modified first.
func (s *Store) ListJSONItems(bucket string) [][]byte {
	dir := filepath.Join(s.rootDir, sanitizeID(bucket))
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	type docEntry struct {
		mod  time.Time
		data []byte
	}
	var docs []docEntry
	for _, e := range entries {
		if e.IsDir() || filepath.Ext(e.Name()) != ".json" {
			continue
		}
		info, ierr := e.Info()
		if ierr != nil {
			continue
		}
		b, rerr := os.ReadFile(filepath.Join(dir, e.Name()))
		if rerr != nil {
			continue
		}
		docs = append(docs, docEntry{mod: info.ModTime(), data: b})
	}
	sort.Slice(docs, func(i, j int) bool {
		return docs[i].mod.After(docs[j].mod)
	})
	out := make([][]byte, len(docs))
	for i, d := range docs {
		out[i] = d.data
	}
	return out
}

// DeleteJSONItem deletes data/<bucket>/<id>.json.
func (s *Store) DeleteJSONItem(bucket, id string) error {
	p := filepath.Join(s.rootDir, sanitizeID(bucket), sanitizeID(id)+".json")
	if _, err := os.Stat(p); err != nil {
		return ErrNotFound
	}
	return os.Remove(p)
}

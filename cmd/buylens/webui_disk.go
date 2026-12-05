package main

import (
	"io/fs"
	"os"
)

func loadWebFS() fs.FS {
	if info, err := os.Stat("web/dist/index.html"); err == nil && !info.IsDir() {
		return os.DirFS("web/dist")
	}
	return nil
}

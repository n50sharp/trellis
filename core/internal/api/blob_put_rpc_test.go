package api

import (
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"trellis.dev/core/internal/blob"
	"trellis.dev/core/internal/errs"
)

func TestBlobPutRPCRoundTrip(t *testing.T) {
	bs, err := blob.New(filepath.Join(t.TempDir(), "blobs"))
	if err != nil {
		t.Fatal(err)
	}
	s := &Server{Blobs: bs}
	raw, _ := json.Marshal(BlobPutParams{Data: base64.StdEncoding.EncodeToString([]byte("frame")), ContentType: "image/jpeg", Encoding: "base64"})
	res, _, e := s.handleBlobPut(raw)
	if e != nil {
		t.Fatalf("blob.put: %v", e)
	}
	r := res.(BlobPutResult)
	if !strings.HasPrefix(r.SHA256, "sha256:") || r.Size != 5 {
		t.Fatalf("result = %+v", r)
	}
	get, _ := json.Marshal(BlobGetParams{Ref: r.SHA256})
	if _, _, e := s.handleBlobGet(nil, "", get); e != nil {
		t.Fatalf("blob.get after put: %v", e)
	}
	if _, _, e := s.handleBlobPut(json.RawMessage(`{"data":"!!","encoding":"base64"}`)); e == nil {
		t.Fatal("bad base64 accepted")
	}
}

func TestBlobPutRPCChunked(t *testing.T) {
	bs, err := blob.New(filepath.Join(t.TempDir(), "blobs"))
	if err != nil {
		t.Fatal(err)
	}
	s := &Server{Blobs: bs}
	put := func(p BlobPutParams) (BlobPutResult, *errs.Error) {
		p.Data = base64.StdEncoding.EncodeToString([]byte(p.Data))
		raw, _ := json.Marshal(p)
		res, _, e := s.handleBlobPut(raw)
		if e != nil {
			return BlobPutResult{}, e
		}
		return res.(BlobPutResult), nil
	}
	if _, e := put(BlobPutParams{Data: "x", UploadID: "../escape"}); e == nil {
		t.Fatal("upload id with a path accepted")
	}
	if r, e := put(BlobPutParams{Data: "hello ", UploadID: "up-00001"}); e != nil || r.SHA256 != "" || r.Size != 6 {
		t.Fatalf("first chunk: %+v %v", r, e)
	}
	r, e := put(BlobPutParams{Data: "world", UploadID: "up-00001", Final: true})
	if e != nil || r.Size != 11 || r.SHA256 != string(blob.Sum256([]byte("hello world"))) {
		t.Fatalf("final chunk: %+v %v", r, e)
	}
	if ents, _ := os.ReadDir(bs.Root()); len(ents) > 0 {
		for _, en := range ents {
			if strings.HasPrefix(en.Name(), ".upload-") {
				t.Fatalf("staging file %s left behind", en.Name())
			}
		}
	}
}

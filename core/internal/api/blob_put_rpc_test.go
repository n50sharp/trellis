package api

import (
	"encoding/base64"
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"

	"trellis.dev/core/internal/blob"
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

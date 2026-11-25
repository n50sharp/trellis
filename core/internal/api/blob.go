// Core API handler for blob.get (JSON-RPC, capped at 8 MiB)
// (docs/spec/05-design.md section 2.2, docs/spec/01-prd.md E04-S02, E05-S07).
package api

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"trellis.dev/core/internal/blob"
	"trellis.dev/core/internal/errs"
)

// MaxBlobGetBytes is the maximum blob size served by blob.get over JSON-RPC base64 (8 MiB).
const MaxBlobGetBytes = 8 * 1024 * 1024

// BlobGetParams are the parameters for blob.get (docs/spec/05-design.md section 2.2).
// Ref accepts "sha256:<64 lowercase hex>" or bare 64-character lowercase hex.
type BlobGetParams struct {
	Ref    string `json:"ref"`
	Offset int64  `json:"offset,omitempty"` // byte range (spec 007 decision 10); contract only, not read yet
	Length int64  `json:"length,omitempty"`
}

// BlobPutParams and BlobPutResult: blob.put over JSON-RPC, base64 like blob.get (spec 008 O8c, design 2.2).
type BlobPutParams struct {
	Data        string `json:"data"`
	ContentType string `json:"content_type"`
	Encoding    string `json:"encoding,omitempty"` // "base64" (the only one)
	// UploadID turns the call into one chunk of a larger blob: chunks with the same id are appended in call order
	// and the one with Final set stores the whole and answers its hash (a release bundle is tens of MiB).
	UploadID string `json:"upload_id,omitempty"`
	Final    bool   `json:"final,omitempty"`
}
type BlobPutResult struct {
	SHA256 string `json:"sha256"` // sha256:<hex>
	Size   int64  `json:"size"`
}

// BlobGetResult is the result of blob.get (docs/spec/05-design.md section 2.2).
type BlobGetResult struct {
	Size     int    `json:"size"`
	Data     string `json:"data"`
	Encoding string `json:"encoding"` // always "base64": JSON-RPC carries bytes as base64 text
}

func parseBlobRef(raw string) (blob.Hash, error) {
	if len(raw) == 64 && !strings.Contains(raw, ":") {
		return blob.ParseHash("sha256:" + raw)
	}
	return blob.ParseHash(raw)
}

func (s *Server) handleBlobGet(_ context.Context, _ string, rawParams json.RawMessage) (any, int, *errs.Error) {
	if len(rawParams) == 0 || string(rawParams) == "null" {
		return nil, rpcCodeInvalidParams, errs.New(CodeInvalid, "blob.get params required")
	}
	var params BlobGetParams
	if err := json.Unmarshal(rawParams, &params); err != nil {
		return nil, rpcCodeInvalidParams, errs.New(CodeInvalid, fmt.Sprintf("invalid blob.get params: %v", err))
	}
	h, err := parseBlobRef(params.Ref)
	if err != nil {
		return nil, rpcCodeInvalidParams, errs.New(CodeInvalid, fmt.Sprintf("invalid blob ref: %v", err))
	}
	if s.Blobs == nil {
		return nil, rpcCodeServerError, errs.New(errs.E_UNAVAILABLE, "blob store is not configured")
	}

	if params.Offset < 0 || params.Length < 0 {
		return nil, rpcCodeInvalidParams, errs.New(CodeInvalid, "blob.get offset and length must be non-negative")
	}
	if params.Length > MaxBlobGetBytes {
		return nil, rpcCodeInvalidParams, errs.New(CodeInvalid, fmt.Sprintf("blob.get length %d exceeds %d-byte JSON-RPC cap", params.Length, MaxBlobGetBytes))
	}
	sz, err := s.Blobs.Size(h)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, rpcCodeServerError, errs.New(errs.E_NOT_FOUND, fmt.Sprintf("blob %s not found", h))
		}
		return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, err.Error())
	}
	if params.Offset > sz {
		return nil, rpcCodeInvalidParams, errs.New(CodeInvalid, fmt.Sprintf("blob %s offset %d exceeds size %d", h, params.Offset, sz))
	}
	toRead := sz - params.Offset
	if params.Length > 0 && params.Length < toRead {
		toRead = params.Length
	}
	if toRead > MaxBlobGetBytes {
		return nil, rpcCodeInvalidParams, errs.New(
			CodeInvalid,
			fmt.Sprintf("blob %s is %d bytes (exceeds %d-byte JSON-RPC cap); pass length <= %d or use the streaming transport", h, toRead, MaxBlobGetBytes, MaxBlobGetBytes),
		)
	}

	var data []byte
	if params.Offset == 0 && toRead == sz {
		rc, gerr := s.Blobs.Get(h)
		if gerr != nil {
			return blobOpenErr(h, gerr)
		}
		defer rc.Close()
		data, err = io.ReadAll(io.LimitReader(rc, MaxBlobGetBytes+1))
	} else {
		path, perr := s.Blobs.Path(h)
		if perr != nil {
			return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, perr.Error())
		}
		f, oerr := os.Open(path)
		if oerr != nil {
			return blobOpenErr(h, oerr)
		}
		defer f.Close()
		if params.Offset > 0 {
			if _, err = f.Seek(params.Offset, io.SeekStart); err != nil {
				return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, err.Error())
			}
		}
		data, err = io.ReadAll(io.LimitReader(f, toRead))
	}
	if err != nil {
		return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, err.Error())
	}
	if len(data) > MaxBlobGetBytes {
		return nil, rpcCodeInvalidParams, errs.New(
			CodeInvalid,
			fmt.Sprintf("blob %s exceeds %d-byte JSON-RPC cap; use the streaming transport", h, MaxBlobGetBytes),
		)
	}

	return BlobGetResult{
		Size:     len(data),
		Data:     base64.StdEncoding.EncodeToString(data),
		Encoding: "base64",
	}, 0, nil
}

func blobOpenErr(h blob.Hash, err error) (any, int, *errs.Error) {
	if errors.Is(err, os.ErrNotExist) {
		return nil, rpcCodeServerError, errs.New(errs.E_NOT_FOUND, fmt.Sprintf("blob %s not found", h))
	}
	return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, err.Error())
}

// handleBlobPut is blob.put over JSON-RPC: base64 data, capped like blob.get (the HTTP /blob/put route stays for
// large bodies). The pane controller stores its before/after frames this way (e2e008 S03).
func (s *Server) handleBlobPut(rawParams json.RawMessage) (any, int, *errs.Error) {
	var params BlobPutParams
	if len(rawParams) == 0 || json.Unmarshal(rawParams, &params) != nil {
		return nil, rpcCodeInvalidParams, errs.New(CodeInvalid, "invalid blob.put params")
	}
	if params.Encoding != "" && params.Encoding != "base64" {
		return nil, rpcCodeInvalidParams, errs.New(CodeInvalid, "blob.put encoding must be base64")
	}
	if s.Blobs == nil {
		return nil, rpcCodeServerError, errs.New(errs.E_UNAVAILABLE, "blob store is not configured")
	}
	data, err := base64.StdEncoding.DecodeString(params.Data)
	if err != nil {
		return nil, rpcCodeInvalidParams, errs.New(CodeInvalid, "blob.put data is not base64")
	}
	if len(data) > MaxBlobGetBytes {
		return nil, rpcCodeInvalidParams, errs.New(CodeInvalid, fmt.Sprintf("blob.put data exceeds %d-byte JSON-RPC cap; use HTTP /blob/put", MaxBlobGetBytes))
	}
	if params.UploadID != "" {
		return s.handleBlobPutChunk(params, data)
	}
	h, err := s.Blobs.Put(bytes.NewReader(data))
	if err != nil {
		return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, err.Error())
	}
	return BlobPutResult{SHA256: h.String(), Size: int64(len(data))}, 0, nil
}

// MaxBlobUploadBytes caps a chunked blob.put upload (a signed aux bundle with its runtime).
const MaxBlobUploadBytes = 512 * 1024 * 1024

var blobUploadID = regexp.MustCompile(`^[A-Za-z0-9_-]{8,64}$`)

// handleBlobPutChunk appends data to the upload's staging file under the blob root and, on the final chunk,
// stores the whole as one blob. A final chunk without earlier ones is a plain put.
func (s *Server) handleBlobPutChunk(params BlobPutParams, data []byte) (any, int, *errs.Error) {
	if !blobUploadID.MatchString(params.UploadID) {
		return nil, rpcCodeInvalidParams, errs.New(CodeInvalid, "blob.put upload_id must be 8 to 64 letters, digits, - or _")
	}
	path := filepath.Join(s.Blobs.Root(), ".upload-"+params.UploadID)
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, err.Error())
	}
	st, serr := f.Stat()
	if serr == nil && st.Size()+int64(len(data)) > MaxBlobUploadBytes {
		f.Close()
		_ = os.Remove(path)
		return nil, rpcCodeInvalidParams, errs.New(CodeInvalid, fmt.Sprintf("blob.put upload exceeds %d bytes", MaxBlobUploadBytes))
	}
	_, werr := f.Write(data)
	if cerr := f.Close(); werr == nil {
		werr = cerr
	}
	if werr != nil {
		_ = os.Remove(path)
		return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, werr.Error())
	}
	if !params.Final {
		return BlobPutResult{Size: st.Size() + int64(len(data))}, 0, nil
	}
	defer os.Remove(path)
	rf, err := os.Open(path)
	if err != nil {
		return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, err.Error())
	}
	defer rf.Close()
	h, err := s.Blobs.Put(rf)
	if err != nil {
		return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, err.Error())
	}
	size, _ := s.Blobs.Size(h)
	return BlobPutResult{SHA256: h.String(), Size: size}, 0, nil
}

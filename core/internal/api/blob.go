// Core API handler for blob.get (JSON-RPC, capped at 8 MiB)
// (docs/spec/05-design.md section 2.2, docs/spec/01-prd.md E04-S02, E05-S07).
package api

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"

	"trellis.dev/core/internal/blob"
	"trellis.dev/core/internal/errs"
)

// MaxBlobGetBytes is the maximum blob size served by blob.get over JSON-RPC base64 (8 MiB).
const MaxBlobGetBytes = 8 * 1024 * 1024

// BlobGetParams are the parameters for blob.get (docs/spec/05-design.md section 2.2).
// Ref accepts "sha256:<64 lowercase hex>" or bare 64-character lowercase hex.
type BlobGetParams struct {
	Ref string `json:"ref"`
	// Offset and Length select a byte range (spec 007 design decision 10); contract only, not read yet.
	Offset int64 `json:"offset,omitempty"`
	Length int64 `json:"length,omitempty"`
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

	sz, err := s.Blobs.Size(h)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, rpcCodeServerError, errs.New(errs.E_NOT_FOUND, fmt.Sprintf("blob %s not found", h))
		}
		return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, err.Error())
	}
	if sz > MaxBlobGetBytes {
		return nil, rpcCodeInvalidParams, errs.New(
			CodeInvalid,
			fmt.Sprintf("blob %s is %d bytes (exceeds %d-byte JSON-RPC cap); use the streaming transport (not yet available)", h, sz, MaxBlobGetBytes),
		)
	}

	rc, err := s.Blobs.Get(h)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, rpcCodeServerError, errs.New(errs.E_NOT_FOUND, fmt.Sprintf("blob %s not found", h))
		}
		return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, err.Error())
	}
	defer rc.Close()

	data, err := io.ReadAll(io.LimitReader(rc, MaxBlobGetBytes+1))
	if err != nil {
		return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, err.Error())
	}
	if len(data) > MaxBlobGetBytes {
		return nil, rpcCodeInvalidParams, errs.New(
			CodeInvalid,
			fmt.Sprintf("blob %s exceeds %d-byte JSON-RPC cap; use the streaming transport (not yet available)", h, MaxBlobGetBytes),
		)
	}

	return BlobGetResult{
		Size:     len(data),
		Data:     base64.StdEncoding.EncodeToString(data),
		Encoding: "base64",
	}, 0, nil
}

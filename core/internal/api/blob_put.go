// Core API handler for blob.put (HTTP POST streaming body into blob.Store.Put, 16 MiB cap;
// spec 008 O8c, docs/spec/05-design.md section 2.2).
package api

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"strings"

	"trellis.dev/core/internal/errs"
)

// MaxBlobPutBytes is the maximum blob size accepted by blob.put (16 MiB).
const MaxBlobPutBytes = 16 * 1024 * 1024

var errBlobTooLarge = errors.New("blob exceeds 16 MiB limit")

type limitedCountingReader struct {
	r      io.Reader
	max, n int64
}

func (l *limitedCountingReader) Read(p []byte) (int, error) {
	rem := l.max - l.n
	if rem <= 0 {
		var probe [1]byte
		if n, err := l.r.Read(probe[:]); n > 0 {
			return 0, errBlobTooLarge
		} else if err != nil {
			return 0, err
		}
		return 0, io.EOF
	}
	if int64(len(p)) > rem {
		p = p[:rem]
	}
	n, err := l.r.Read(p)
	l.n += int64(n)
	return n, err
}

func (s *Server) handleBlobPutHTTP(w http.ResponseWriter, r *http.Request) {
	if s.Blobs == nil {
		WriteHTTPError(w, http.StatusServiceUnavailable, errs.New(errs.E_UNAVAILABLE, "blob store is not configured"))
		return
	}
	if ct := strings.TrimSpace(r.Header.Get("Content-Type")); ct != "" {
		if _, _, err := mime.ParseMediaType(ct); err != nil {
			WriteHTTPError(w, http.StatusBadRequest, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("invalid Content-Type %q: %v", ct, err)))
			return
		}
	}
	lr := &limitedCountingReader{r: r.Body, max: MaxBlobPutBytes}
	h, err := s.Blobs.Put(lr)
	if err != nil {
		if errors.Is(err, errBlobTooLarge) {
			WriteHTTPError(w, http.StatusRequestEntityTooLarge, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("blob exceeds %d-byte cap", MaxBlobPutBytes)))
			return
		}
		WriteHTTPError(w, http.StatusInternalServerError, errs.New(errs.E_INTERNAL, err.Error()))
		return
	}
	body, _ := json.Marshal(BlobPutResult{SHA256: h.String(), Size: lr.n})
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Content-Length", fmt.Sprint(len(body)+1))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(append(body, '\n'))
}

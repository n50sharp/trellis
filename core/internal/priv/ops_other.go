//go:build !linux && !windows

package priv

import (
	"context"
	"errors"
)

// SystemOps is only implemented on Linux and Windows.
type SystemOps struct{ Root, HomesDir string }

func (SystemOps) CreateAccount(context.Context, string) (Response, error) {
	return Response{}, errors.New("unsupported OS")
}
func (SystemOps) DeleteAccount(context.Context, string) error { return errors.New("unsupported OS") }
func (SystemOps) ApplyACL(context.Context, string, string, string) error {
	return errors.New("unsupported OS")
}

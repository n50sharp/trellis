//go:build !windows

package main

import "errors"

var errSignNA = errors.New("not applicable")

func verifyExeSignature(string) (string, error) { return "", errSignNA }

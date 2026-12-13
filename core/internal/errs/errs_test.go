// Package errs implements the shared error enum and Error type as specified in
// docs/spec/05-design.md section 5.1 (E15-S05, E20-S01).
package errs

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

type schemaErrorsFile struct {
	Schema        string   `json:"$schema"`
	SchemaVersion int      `json:"schema_version"`
	Enum          []string `json:"enum"`
	Errors        []struct {
		Code      string `json:"code"`
		Meaning   string `json:"meaning"`
		Retry     string `json:"retry"`
		Retryable bool   `json:"retryable"`
	} `json:"errors"`
	Defs struct {
		ErrorCode struct {
			Enum []string `json:"enum"`
		} `json:"ErrorCode"`
	} `json:"$defs"`
}

func diffSets(goItems, jsonItems []string) (missingInGo, extraInGo []string) {
	goMap := make(map[string]struct{}, len(goItems))
	for _, item := range goItems {
		goMap[item] = struct{}{}
	}
	jsonMap := make(map[string]struct{}, len(jsonItems))
	for _, item := range jsonItems {
		jsonMap[item] = struct{}{}
		if _, ok := goMap[item]; !ok {
			missingInGo = append(missingInGo, item)
		}
	}
	for _, item := range goItems {
		if _, ok := jsonMap[item]; !ok {
			extraInGo = append(extraInGo, item)
		}
	}
	return missingInGo, extraInGo
}

func TestErrorsSchemaConformance(t *testing.T) {
	schemaPath := filepath.Join("..", "..", "..", "schema", "v1", "errors.json")
	raw, err := os.ReadFile(schemaPath)
	if err != nil {
		t.Fatalf("read %s: %v", schemaPath, err)
	}

	var parsed schemaErrorsFile
	if err := json.Unmarshal(raw, &parsed); err != nil {
		t.Fatalf("unmarshal %s: %v", schemaPath, err)
	}

	if parsed.Schema != "https://json-schema.org/draft/2020-12/schema" {
		t.Errorf("$schema = %q, want 2020-12", parsed.Schema)
	}
	if parsed.SchemaVersion != 1 {
		t.Errorf("schema_version = %d, want 1", parsed.SchemaVersion)
	}
	if len(parsed.Errors) == 0 {
		t.Fatal("schema errors list is empty")
	}
	if len(parsed.Enum) != len(parsed.Errors) {
		t.Fatalf("schema enum len (%d) != errors len (%d)", len(parsed.Enum), len(parsed.Errors))
	}
	if len(parsed.Defs.ErrorCode.Enum) != len(parsed.Errors) {
		t.Fatalf("$defs.ErrorCode.enum len (%d) != errors len (%d)", len(parsed.Defs.ErrorCode.Enum), len(parsed.Errors))
	}

	jsonCodes := make([]string, 0, len(parsed.Errors))
	jsonSeen := make(map[string]struct{}, len(parsed.Errors))
	for i, entry := range parsed.Errors {
		if parsed.Enum[i] != entry.Code {
			t.Errorf("enum[%d] = %q != errors[%d].code = %q", i, parsed.Enum[i], i, entry.Code)
		}
		if parsed.Defs.ErrorCode.Enum[i] != entry.Code {
			t.Errorf("$defs.ErrorCode.enum[%d] = %q != errors[%d].code = %q", i, parsed.Defs.ErrorCode.Enum[i], i, entry.Code)
		}
		if entry.Code == "" {
			t.Errorf("errors[%d] has empty code", i)
		}
		if entry.Meaning == "" {
			t.Errorf("errors[%d] (%s) has empty meaning", i, entry.Code)
		}
		if entry.Retry == "" {
			t.Errorf("errors[%d] (%s) has empty retry description", i, entry.Code)
		}
		if _, dup := jsonSeen[entry.Code]; dup {
			t.Errorf("duplicate code %q in %s", entry.Code, schemaPath)
		}
		jsonSeen[entry.Code] = struct{}{}
		jsonCodes = append(jsonCodes, entry.Code)
	}

	// Verify all exported Go constants are listed in orderedSpecs.
	exportedConsts := []string{
		E_BAD_REQUEST,
		E_UNAUTHENTICATED,
		E_FORBIDDEN,
		E_POLICY_FORBID,
		E_POLICY_ASK,
		E_HARDLINE,
		E_NOT_FOUND,
		E_CONFLICT,
		E_EXPIRED,
		E_STALE_EPOCH,
		E_BAD_SIGNATURE,
		E_UNAVAILABLE,
		E_TIMEOUT,
		E_RATE_LIMITED,
		E_CAP_REACHED,
		E_STOPPED,
		E_DEGRADED,
		E_PROVIDER,
		E_INTERNAL,
		E_UNKNOWN,
	}
	goCodes := make([]string, len(orderedSpecs))
	for i, s := range orderedSpecs {
		goCodes[i] = s.Code
	}
	if m, e := diffSets(goCodes, exportedConsts); len(m) > 0 || len(e) > 0 {
		t.Fatalf("orderedSpecs vs exported constants mismatch: missing=%v extra=%v", m, e)
	}

	missingInGo, extraInGo := diffSets(goCodes, jsonCodes)
	if len(missingInGo) > 0 {
		t.Errorf("codes in %s missing from Go errs: %v", schemaPath, missingInGo)
	}
	if len(extraInGo) > 0 {
		t.Errorf("codes in Go errs missing from %s: %v", schemaPath, extraInGo)
	}

	goSet := make(map[string]Spec, len(orderedSpecs))
	for _, s := range orderedSpecs {
		if _, dup := goSet[s.Code]; dup {
			t.Errorf("duplicate code %q in Go orderedSpecs", s.Code)
		}
		goSet[s.Code] = s
	}

	for _, entry := range parsed.Errors {
		goSpec, ok := goSet[entry.Code]
		if !ok {
			continue
		}
		if goSpec.Meaning != entry.Meaning {
			t.Errorf("code %q Meaning in Go = %q, in JSON = %q", entry.Code, goSpec.Meaning, entry.Meaning)
		}
		if goSpec.Retry != entry.Retry {
			t.Errorf("code %q Retry in Go = %q, in JSON = %q", entry.Code, goSpec.Retry, entry.Retry)
		}
		if goSpec.Retryable != entry.Retryable {
			t.Errorf("code %q Retryable in Go = %v, in JSON = %v", entry.Code, goSpec.Retryable, entry.Retryable)
		}
		if !IsValidCode(entry.Code) {
			t.Errorf("IsValidCode(%q) = false, want true", entry.Code)
		}
	}

	if IsValidCode("E_NOT_A_CODE") {
		t.Error("IsValidCode(\"E_NOT_A_CODE\") = true, want false")
	}

	// Verify two-way diff detects divergence in either direction.
	if m, _ := diffSets(goCodes[:len(goCodes)-1], jsonCodes); len(m) != 1 {
		t.Errorf("diffSets failed to detect missing Go code: got %v", m)
	}
	if _, e := diffSets(append(append([]string{}, goCodes...), "E_EXTRA"), jsonCodes); len(e) != 1 {
		t.Errorf("diffSets failed to detect extra Go code: got %v", e)
	}
}

func TestErrorImplementsStdError(t *testing.T) {
	e := Error{
		Code:      E_UNAVAILABLE,
		Message:   "overlord unreachable",
		Retryable: true,
	}
	var err error = e
	if got, want := err.Error(), "E_UNAVAILABLE: overlord unreachable"; got != want {
		t.Errorf("Error.Error() = %q, want %q", got, want)
	}

	codeOnly := Error{Code: E_FORBIDDEN}
	if got, want := codeOnly.Error(), "E_FORBIDDEN"; got != want {
		t.Errorf("code-only Error.Error() = %q, want %q", got, want)
	}

	msgOnly := Error{Message: "something failed"}
	if got, want := msgOnly.Error(), "something failed"; got != want {
		t.Errorf("msg-only Error.Error() = %q, want %q", got, want)
	}

	ptrErr := New(E_UNAVAILABLE, "overlord unreachable")
	if !ptrErr.Retryable {
		t.Errorf("New(E_UNAVAILABLE).Retryable = false, want true")
	}
	var target *Error
	if !errors.As(ptrErr, &target) {
		t.Fatalf("errors.As failed for *Error")
	}
	if target.Code != E_UNAVAILABLE {
		t.Errorf("target.Code = %q, want %q", target.Code, E_UNAVAILABLE)
	}

	defaultMsgErr := New(E_BAD_REQUEST, "")
	if defaultMsgErr.Message != specsByCode[E_BAD_REQUEST].Meaning {
		t.Errorf("New(E_BAD_REQUEST, \"\").Message = %q, want %q", defaultMsgErr.Message, specsByCode[E_BAD_REQUEST].Meaning)
	}
	if defaultMsgErr.Retryable {
		t.Errorf("New(E_BAD_REQUEST).Retryable = true, want false")
	}
}

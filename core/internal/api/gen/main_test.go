// Package main tests the core-api.json generator against the committed schema
// and verifies that every method implemented in Server.dispatch is covered.
//
// Specification references:
//   - docs/spec/05-design.md section 2.2 (Methods and permission table)
//   - docs/spec/05-design.md section 6.3 (internal/api method table generated from schema/v1/core-api.json)
//   - docs/spec/01-prd.md story E15-S05 (Additive-only core API compatibility)
package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"trellis.dev/core/internal/api"
)

func TestCoreAPISchemaMatchesGenerated(t *testing.T) {
	root, err := findRepoRoot()
	if err != nil {
		t.Fatalf("findRepoRoot: %v", err)
	}

	generated, err := generateCoreAPISchema(root)
	if err != nil {
		t.Fatalf("generateCoreAPISchema: %v", err)
	}

	schemaPath := filepath.Join(root, "schema", "v1", "core-api.json")
	committed, err := os.ReadFile(schemaPath)
	if err != nil {
		t.Fatalf("read %s: %v (run: cd core && go run ./internal/api/gen)", schemaPath, err)
	}

	if !bytes.Equal(committed, generated) {
		t.Fatalf("%s is out of date with core/internal/api.\nRun: cd core && go run ./internal/api/gen", schemaPath)
	}
}

func TestCoreAPISchemaStructureAndCoverage(t *testing.T) {
	root, err := findRepoRoot()
	if err != nil {
		t.Fatalf("findRepoRoot: %v", err)
	}

	generated, err := generateCoreAPISchema(root)
	if err != nil {
		t.Fatalf("generateCoreAPISchema: %v", err)
	}

	var doc coreAPISchema
	if err := json.Unmarshal(generated, &doc); err != nil {
		t.Fatalf("unmarshal generated schema: %v", err)
	}

	if doc.SchemaVersion != 1 {
		t.Errorf("schema_version = %d, want 1", doc.SchemaVersion)
	}
	if doc.APIVersion != api.APIVersionV1 {
		t.Errorf("api_version = %q, want %q", doc.APIVersion, api.APIVersionV1)
	}
	if len(doc.Methods) != len(api.MethodPermissions) {
		t.Errorf("methods count = %d, want %d", len(doc.Methods), len(api.MethodPermissions))
	}
	for method := range api.MethodPermissions {
		m, ok := doc.Methods[method]
		if !ok {
			t.Errorf("method %q from api.MethodPermissions missing in schema", method)
			continue
		}
		if len(m.Permissions) == 0 {
			t.Errorf("method %q has empty permissions", method)
		}
	}

	if err := verifyDispatchCoverage(root); err != nil {
		t.Fatalf("verifyDispatchCoverage: %v", err)
	}
}

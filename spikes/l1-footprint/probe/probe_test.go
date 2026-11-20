package main

import (
	"path/filepath"
	"testing"
)

func TestExerciseSQLiteAndCedar(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "probe.db")
	if err := exerciseSQLite(dbPath); err != nil {
		t.Fatalf("exerciseSQLite failed: %v", err)
	}
	if err := exerciseCedar(); err != nil {
		t.Fatalf("exerciseCedar failed: %v", err)
	}
}

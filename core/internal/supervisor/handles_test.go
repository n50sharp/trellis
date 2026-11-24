package supervisor

import (
	"reflect"
	"testing"

	"trellis.dev/core/internal/errs"
)

func TestResolveExtraHandleArgs(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name     string
		args     []string
		handles  []uintptr
		want     []string
		wantCode string
	}{
		{
			name:    "replaces two CDP pipe handles",
			args:    []string{"--headless", "--no-sandbox", "--remote-debugging-io-pipes=" + ExtraHandlesPlaceholder},
			handles: []uintptr{120, 124},
			want:    []string{"--headless", "--no-sandbox", "--remote-debugging-io-pipes=120,124"},
		},
		{
			name:    "replaces single handle",
			args:    []string{"--pipe=" + ExtraHandlesPlaceholder},
			handles: []uintptr{42},
			want:    []string{"--pipe=42"},
		},
		{
			name:    "no placeholder leaves args unchanged with handles",
			args:    []string{"--headless", "--flag=1"},
			handles: []uintptr{120, 124},
			want:    []string{"--headless", "--flag=1"},
		},
		{
			name:    "no placeholder and no handles",
			args:    []string{"/c", "echo ok"},
			handles: nil,
			want:    []string{"/c", "echo ok"},
		},
		{
			name:    "empty args",
			args:    nil,
			handles: []uintptr{120, 124},
			want:    []string{},
		},
		{
			name:     "placeholder without handles returns E_BAD_REQUEST",
			args:     []string{"--remote-debugging-io-pipes=" + ExtraHandlesPlaceholder},
			handles:  nil,
			wantCode: errs.E_BAD_REQUEST,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			orig := append([]string(nil), tc.args...)
			got, err := ResolveExtraHandleArgs(tc.args, tc.handles)
			if tc.wantCode != "" {
				assertErrCode(t, err, tc.wantCode)
				return
			}
			if err != nil {
				t.Fatalf("ResolveExtraHandleArgs: %v", err)
			}
			if !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("got %q, want %q", got, tc.want)
			}
			if !reflect.DeepEqual(tc.args, orig) {
				t.Fatalf("input args mutated: got %q, want %q", tc.args, orig)
			}
		})
	}
}

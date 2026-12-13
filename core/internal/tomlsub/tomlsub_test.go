// Tests for package tomlsub, the one TOML-subset reader behind egress.toml, sandbox.toml and the aux
// config check (docs/spec/05-design.md section 2.3 and section 8).
package tomlsub_test

import (
	"reflect"
	"strings"
	"testing"

	"trellis.dev/core/internal/tomlsub"
)

const path = "test.toml"

func TestParseEdgeLines(t *testing.T) {
	for _, tc := range []struct {
		name, in   string
		table, key string
		want       any
		line       int
	}{
		{name: "hash in single quotes", in: `key = 'a#b' # c`, key: "key", want: "a#b", line: 1},
		{name: "hash in double quotes", in: `key = "a#b" # c`, key: "key", want: "a#b", line: 1},
		{name: "escaped quote", in: `key = "a\"b # c"`, key: "key", want: `a"b # c`, line: 1},
		{name: "escapes", in: `key = "a\tb\\r"`, key: "key", want: "a\tb\\r", line: 1},
		{name: "literal backslash", in: `key = 'a\tb\' # c`, key: "key", want: `a\tb\`, line: 1},
		{name: "bools", in: `key = false # c`, key: "key", want: false, line: 1},
		{name: "int with underscores", in: `key = 1_000`, key: "key", want: float64(1000), line: 1},
		{name: "float", in: `key = 1.5# c`, key: "key", want: 1.5, line: 1},
		{name: "empty array", in: `key = []`, key: "key", want: []string{}, line: 1},
		{name: "array over lines", in: "# c\nkey = [ # open\n  \"a\", # one\n\n  # alone ]\n  'b', # trailing comma\n] # close", key: "key", want: []string{"a", "b"}, line: 2},
		{name: "array string holds comma bracket hash", in: `key = ["a,b", "]", '#', "x\"]"] # ]`, key: "key", want: []string{"a,b", "]", "#", `x"]`}, line: 1},
		{name: "array lines holding brackets", in: "key = [\n\"]\",\n\"#\"\n]\n", key: "key", want: []string{"]", "#"}, line: 1},
		{name: "multi-line basic on one line", in: `key = """x""" # c`, key: "key", want: "x", line: 1},
		{name: "multi-line basic", in: "key = \"\"\"\none # not a comment\ntwo\\n\"\"\" # c", key: "key", want: "one # not a comment\ntwo\\n", line: 1},
		{name: "multi-line literal", in: "key = '''a\n[b]\n'''", key: "key", want: "a\n[b]\n", line: 1},
		{name: "quoted key", in: `"a b.c" = "v"`, key: "a b.c", want: "v", line: 1},
		{name: "literal quoted key", in: `'a b' = "v"`, key: "a b", want: "v", line: 1},
		{name: "quoted header", in: "[\"linux\"]\nkey = \"v\"", table: "linux", key: "key", want: "v", line: 2},
		{name: "dotted header with spaces", in: "[ profile . a ] # c\nkey = \"v\"", table: "profile.a", key: "key", want: "v", line: 2},
		{name: "dotted header quoted part", in: "[profile.\"a\"]\nkey = \"v\"", table: "profile.a", key: "key", want: "v", line: 2},
		{name: "dotted header literal part", in: "[profile.'a b']\nkey = \"v\"", table: "profile.a b", key: "key", want: "v", line: 2},
		{name: "CRLF", in: "# c\r\n[t]\r\nkey = \"v\" # c\r\n", table: "t", key: "key", want: "v", line: 3},
		{name: "CRLF array and multi-line", in: "key = [\r\n\"a\",\r\n]\r\nm = \"\"\"x\r\ny\"\"\"\r\n", key: "m", want: "x\ny", line: 4},
		{name: "indentation and tabs", in: "\t[t]\n\t key\t=\t\"v\"  \t", table: "t", key: "key", want: "v", line: 2},
	} {
		doc, err := tomlsub.Parse([]byte(tc.in), path)
		if err != nil {
			t.Errorf("%s: Parse(%q): %v", tc.name, tc.in, err)
			continue
		}
		e, ok := doc.Table(tc.table).Get(tc.key)
		if !ok || e.Key != tc.key || e.Line != tc.line || !reflect.DeepEqual(e.Value, tc.want) {
			t.Errorf("%s: Parse(%q) [%s] %q = %#v, %v; want %#v on line %d", tc.name, tc.in, tc.table, tc.key, e, ok, tc.want, tc.line)
		}
	}
}

func TestParseErrors(t *testing.T) {
	for _, tc := range []struct {
		name, in, want string
	}{
		{name: "no equals", in: "# c\nnope", want: "test.toml line 2: "},
		{name: "empty key", in: "= 1", want: "test.toml line 1: "},
		{name: "dotted key", in: `a.b = "v"`, want: "test.toml line 1: "},
		{name: "empty value", in: "k =", want: "test.toml line 1: "},
		{name: "bare word", in: "\nk = bar", want: "test.toml line 2: "},
		{name: "upper case bool", in: "k = TRUE", want: "test.toml line 1: "},
		{name: "nan", in: "k = nan", want: "test.toml line 1: "},
		{name: "inline table", in: "k = { a = 1 }", want: "test.toml line 1: "},
		{name: "unterminated basic string", in: `k = "a`, want: "test.toml line 1: "},
		{name: "unterminated literal string", in: `k = 'a`, want: "test.toml line 1: "},
		{name: "content after string", in: `k = "a" b`, want: "test.toml line 1: "},
		{name: "content after literal string", in: `k = 'a'b'`, want: "test.toml line 1: "},
		{name: "unterminated array", in: "\nk = [\n\"a\",\n", want: "test.toml line 2: "},
		{name: "array double comma", in: `k = ["a",,"b"]`, want: "test.toml line 1: "},
		{name: "array only comma", in: "k = [,]", want: "test.toml line 1: "},
		{name: "array missing comma", in: `k = ["a" "b"]`, want: "test.toml line 1: "},
		{name: "array of numbers", in: "k = [1]", want: "test.toml line 1: "},
		{name: "content after array", in: `k = ["a"] x`, want: "test.toml line 1: "},
		{name: "unterminated multi-line string", in: "\nk = \"\"\"\nx\n", want: "test.toml line 2: "},
		{name: "content after multi-line string", in: "k = \"\"\"\nx\"\"\" y", want: "test.toml line 2: "},
		{name: "unterminated header", in: "[x = 1", want: "test.toml line 1: "},
		{name: "empty header", in: "# c\n[]", want: "test.toml line 2: "},
		{name: "array of tables", in: "[[linux]]", want: "test.toml line 1: "},
		{name: "space in bare header", in: "[lin ux]", want: "test.toml line 1: "},
		{name: "trailing dot in header", in: "[a.]", want: "test.toml line 1: "},
		{name: "error line with CRLF", in: "# c\r\n\r\nk = bar\r\n", want: "test.toml line 3: "},
		{name: "line after multi-line values", in: "a = [\n\"x\"\n]\nb = \"\"\"\ny\n\"\"\"\nk = bar", want: "test.toml line 7: "},
	} {
		_, err := tomlsub.Parse([]byte(tc.in), path)
		if err == nil || !strings.HasPrefix(err.Error(), tc.want) {
			t.Errorf("%s: Parse(%q) err = %v, want prefix %q", tc.name, tc.in, err, tc.want)
		}
	}
}

func TestTablesAndDuplicates(t *testing.T) {
	doc, err := tomlsub.Parse([]byte("r = 1\n[a]\nk = \"one\"\nk = \"two\"\n[b]\n[a] # again\nk = \"three\"\nz = true\n"), path)
	if err != nil {
		t.Fatal(err)
	}
	type head struct {
		name string
		line int
		keys string
	}
	var got []head
	for _, tb := range doc.Tables {
		var keys []string
		for _, e := range tb.Entries {
			keys = append(keys, e.Key)
		}
		got = append(got, head{tb.Name, tb.Line, strings.Join(keys, ",")})
	}
	want := []head{{"", 0, "r"}, {"a", 2, "k,k"}, {"b", 5, ""}, {"a", 6, "k,z"}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("Tables = %v, want %v", got, want)
	}

	a := doc.Table("a")
	var lines []int
	for _, e := range a.Entries {
		lines = append(lines, e.Line)
	}
	if !reflect.DeepEqual(lines, []int{3, 4, 7, 8}) {
		t.Errorf("Table(a) entry lines = %v, want [3 4 7 8]", lines)
	}
	if e, ok := a.Get("k"); !ok || e.Value != "three" || e.Line != 7 {
		t.Errorf("Get(k) = %+v, %v; want the last one", e, ok)
	}
	if _, ok := a.Get("r"); ok {
		t.Error("Table(a) holds the root key r")
	}
	if _, ok := doc.Table("").Get("r"); !ok {
		t.Error("Table(\"\") lacks the root key r")
	}
	if n := len(doc.Table("missing").Entries); n != 0 {
		t.Errorf("Table(missing) has %d entries", n)
	}

	empty, err := tomlsub.Parse(nil, path)
	if err != nil || len(empty.Tables) != 1 || empty.Tables[0].Name != "" || len(empty.Tables[0].Entries) != 0 {
		t.Fatalf("Parse(nil) = %+v, %v", empty, err)
	}
	if got := doc.Errorf(9, "bad %s %d", "x", 2).Error(); got != "test.toml line 9: bad x 2" {
		t.Errorf("Errorf = %q", got)
	}
}

func TestEntryGetters(t *testing.T) {
	get := func(v string) tomlsub.Entry {
		t.Helper()
		doc, err := tomlsub.Parse([]byte("k = "+v), path)
		if err != nil {
			t.Fatalf("Parse(%q): %v", v, err)
		}
		e, ok := doc.Table("").Get("k")
		if !ok {
			t.Fatalf("Parse(%q): no k", v)
		}
		return e
	}

	if s, err := get(`"v"`).Str(); err != nil || s != "v" {
		t.Errorf("Str = %q, %v", s, err)
	}
	for _, v := range []string{"true", "1", `["v"]`} {
		if _, err := get(v).Str(); err == nil {
			t.Errorf("Str accepted %s", v)
		}
	}
	for v, want := range map[string]bool{"true": true, "false": false} {
		if b, err := get(v).Bool(); err != nil || b != want {
			t.Errorf("Bool(%s) = %v, %v", v, b, err)
		}
	}
	for _, v := range []string{`"true"`, "1", "0", `[]`} {
		if _, err := get(v).Bool(); err == nil {
			t.Errorf("Bool accepted %s", v)
		}
	}
	for v, want := range map[string]int{"0": 0, "-7": -7, "1_000": 1000, "120.0": 120, "1e3": 1000} {
		if n, err := get(v).Int(); err != nil || n != want {
			t.Errorf("Int(%s) = %d, %v; want %d", v, n, err, want)
		}
	}
	for _, v := range []string{`"120"`, "1.5", "inf", "-inf", "true", `[]`} {
		if n, err := get(v).Int(); err == nil {
			t.Errorf("Int accepted %s as %d", v, n)
		}
	}
	if a, err := get(`["a", 'b']`).Strings(); err != nil || !reflect.DeepEqual(a, []string{"a", "b"}) {
		t.Errorf("Strings = %v, %v", a, err)
	}
	for _, v := range []string{`"a"`, "1", "true"} {
		if _, err := get(v).Strings(); err == nil {
			t.Errorf("Strings accepted %s", v)
		}
	}
}

func TestStripComment(t *testing.T) {
	for in, want := range map[string]string{
		"":                    "",
		"# c":                 "",
		"a = 1 # c":           "a = 1 ",
		"a = 1#c":             "a = 1",
		`a = "#" # c`:         `a = "#" `,
		`a = '#' # c`:         `a = '#' `,
		`a = "\"#" # c`:       `a = "\"#" `,
		`a = 'x\' # c`:        `a = 'x\' `,
		`a = "it's # in" # c`: `a = "it's # in" `,
		`[t] # "c"`:           "[t] ",
		`a = "open # kept`:    `a = "open # kept`,
	} {
		if got := tomlsub.StripComment(in); got != want {
			t.Errorf("StripComment(%q) = %q, want %q", in, got, want)
		}
	}
}

// Package tomlsub is the one reader of the TOML subset used by aux.toml, egress.toml and
// sandbox.toml (docs/spec/05-design.md sections 2.3 and 8): [tables], bare and quoted keys, basic,
// literal and multi-line strings, string arrays, numbers, booleans and # comments. Anything else is
// an error that names the file and line.
package tomlsub

import (
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"
)

// Entry is one key = value line. Value is a string, bool, float64 or []string.
type Entry struct {
	Key   string
	Value any
	Line  int
}

// Str is the value as a string.
func (e Entry) Str() (string, error) {
	if s, ok := e.Value.(string); ok {
		return s, nil
	}
	return "", fmt.Errorf("expected quoted string, got %v", e.Value)
}

// Bool is the value as true or false.
func (e Entry) Bool() (bool, error) {
	if b, ok := e.Value.(bool); ok {
		return b, nil
	}
	return false, fmt.Errorf("expected true or false, got %v", e.Value)
}

// Int is the value as a number with no fraction.
func (e Entry) Int() (int, error) {
	if f, ok := e.Value.(float64); ok && f == math.Trunc(f) && math.Abs(f) <= 1<<53 {
		return int(f), nil
	}
	return 0, fmt.Errorf("expected a whole number, got %v", e.Value)
}

// Strings is the value as an array of strings.
func (e Entry) Strings() ([]string, error) {
	if a, ok := e.Value.([]string); ok {
		return a, nil
	}
	return nil, fmt.Errorf("expected [\"...\", ...], got %v", e.Value)
}

// Table holds the lines under one [name] header, in file order.
type Table struct {
	Name    string
	Line    int
	Entries []Entry
}

// Get returns the last entry for key.
func (t Table) Get(key string) (Entry, bool) {
	for i := len(t.Entries) - 1; i >= 0; i-- {
		if t.Entries[i].Key == key {
			return t.Entries[i], true
		}
	}
	return Entry{}, false
}

// Doc is a parsed file. Tables[0] holds the keys before the first header; then there is one Table per
// header in file order, so a repeated header appears twice.
type Doc struct {
	Tables []Table
	path   string
}

// Table merges the entries of every [name] header.
func (d *Doc) Table(name string) Table {
	out := Table{Name: name}
	for _, t := range d.Tables {
		if t.Name == name {
			out.Entries = append(out.Entries, t.Entries...)
		}
	}
	return out
}

// Errorf builds an error that names the file and line.
func (d *Doc) Errorf(line int, format string, args ...any) error {
	return fmt.Errorf("%s line %d: %s", d.path, line, fmt.Sprintf(format, args...))
}

// Parse reads data. Every error names path and the line: "<path> line N: msg".
func Parse(data []byte, path string) (*Doc, error) {
	doc := &Doc{Tables: []Table{{}}, path: path}
	lines := strings.Split(strings.ReplaceAll(string(data), "\r\n", "\n"), "\n")
	bad := doc.Errorf

	for idx := 0; idx < len(lines); idx++ {
		lineNum := idx + 1
		noComment := strings.TrimSpace(StripComment(lines[idx]))
		if noComment == "" {
			continue
		}
		if strings.HasPrefix(noComment, "[") {
			if !strings.HasSuffix(noComment, "]") {
				return nil, bad(lineNum, "unterminated table header")
			}
			name, err := parseTableHeader(noComment[1 : len(noComment)-1])
			if err != nil {
				return nil, bad(lineNum, "%v", err)
			}
			doc.Tables = append(doc.Tables, Table{Name: name, Line: lineNum})
			continue
		}
		eqIdx := findAssignment(noComment)
		if eqIdx <= 0 {
			return nil, bad(lineNum, "expected key = value")
		}
		key, err := parseKey(noComment[:eqIdx])
		if err != nil {
			return nil, bad(lineNum, "%v", err)
		}
		rawLine := lines[idx]
		rawEq := strings.IndexByte(rawLine, '=')
		if rawEq < 0 {
			return nil, bad(lineNum, "expected key = value")
		}
		valPart := rawLine[rawEq+1:]
		trimmedVal := strings.TrimLeft(valPart, " \t")

		var parsed any
		switch {
		case strings.HasPrefix(trimmedVal, `"""`) || strings.HasPrefix(trimmedVal, `'''`):
			delim := trimmedVal[:3]
			acc := trimmedVal[3:]
			acc = strings.TrimPrefix(acc, "\n")
			closeIdx := strings.Index(acc, delim)
			for closeIdx == -1 {
				idx++
				if idx >= len(lines) {
					return nil, bad(lineNum, "unterminated multiline string for key %q", key)
				}
				if len(acc) > 0 {
					acc += "\n" + lines[idx]
				} else {
					acc = lines[idx]
				}
				closeIdx = strings.Index(acc, delim)
			}
			after := strings.TrimSpace(StripComment(acc[closeIdx+3:]))
			if after != "" {
				return nil, bad(idx+1, "unexpected trailing content after multiline string")
			}
			parsed = acc[:closeIdx]
		case strings.HasPrefix(trimmedVal, "["):
			acc := trimmedVal
			for !isArrayBalanced(acc) {
				idx++
				if idx >= len(lines) {
					return nil, bad(lineNum, "unterminated array for key %q", key)
				}
				acc += "\n" + lines[idx]
			}
			arr, err := parseStringArray(acc)
			if err != nil {
				return nil, bad(lineNum, "%v", err)
			}
			parsed = arr
		default:
			v, err := parseScalar(StripComment(valPart))
			if err != nil {
				return nil, bad(lineNum, "%v", err)
			}
			parsed = v
		}
		cur := &doc.Tables[len(doc.Tables)-1]
		cur.Entries = append(cur.Entries, Entry{Key: key, Value: parsed, Line: lineNum})
	}
	return doc, nil
}

// StripComment cuts a # comment that is outside quotes.
func StripComment(raw string) string {
	inBasic, inLiteral, escaped := false, false, false
	for i := 0; i < len(raw); i++ {
		ch := raw[i]
		if inBasic {
			if escaped {
				escaped = false
			} else if ch == '\\' {
				escaped = true
			} else if ch == '"' {
				inBasic = false
			}
			continue
		}
		if inLiteral {
			if ch == '\'' {
				inLiteral = false
			}
			continue
		}
		switch ch {
		case '"':
			inBasic = true
		case '\'':
			inLiteral = true
		case '#':
			return raw[:i]
		}
	}
	return raw
}

func parseTableHeader(body string) (string, error) {
	s := strings.TrimSpace(body)
	if s == "" {
		return "", errors.New("empty TOML table header")
	}
	var parts []string
	i := 0
	for i < len(s) {
		for i < len(s) && (s[i] == ' ' || s[i] == '\t') {
			i++
		}
		if i >= len(s) {
			break
		}
		switch s[i] {
		case '"':
			end := findClosingBasicQuote(s, i+1)
			if end < 0 {
				return "", errors.New("unterminated quoted table key")
			}
			unq, err := strconv.Unquote(s[i : end+1])
			if err != nil {
				return "", err
			}
			parts = append(parts, unq)
			i = end + 1
		case '\'':
			end := strings.IndexByte(s[i+1:], '\'')
			if end < 0 {
				return "", errors.New("unterminated literal table key")
			}
			parts = append(parts, s[i+1:i+1+end])
			i += end + 2
		default:
			start := i
			for i < len(s) && isBareKeyChar(s[i]) {
				i++
			}
			if i == start {
				return "", fmt.Errorf("unexpected character %q in table header", s[i])
			}
			parts = append(parts, s[start:i])
		}
		for i < len(s) && (s[i] == ' ' || s[i] == '\t') {
			i++
		}
		if i < len(s) {
			if s[i] != '.' {
				return "", fmt.Errorf("expected '.' in table header near %q", s[i:])
			}
			i++
			if i >= len(s) {
				return "", errors.New("trailing '.' in table header")
			}
		}
	}
	return strings.Join(parts, "."), nil
}

func findAssignment(line string) int {
	if line == "" {
		return -1
	}
	if line[0] == '"' {
		end := findClosingBasicQuote(line, 1)
		if end < 0 {
			return -1
		}
		rest := strings.TrimLeft(line[end+1:], " \t")
		if !strings.HasPrefix(rest, "=") {
			return -1
		}
		return strings.IndexByte(line[end+1:], '=') + end + 1
	}
	if line[0] == '\'' {
		end := strings.IndexByte(line[1:], '\'')
		if end < 0 {
			return -1
		}
		end += 1
		rest := strings.TrimLeft(line[end+1:], " \t")
		if !strings.HasPrefix(rest, "=") {
			return -1
		}
		return strings.IndexByte(line[end+1:], '=') + end + 1
	}
	return strings.IndexByte(line, '=')
}

func parseKey(raw string) (string, error) {
	k := strings.TrimSpace(raw)
	if len(k) >= 2 && k[0] == '"' && k[len(k)-1] == '"' {
		return strconv.Unquote(k)
	}
	if len(k) >= 2 && k[0] == '\'' && k[len(k)-1] == '\'' {
		return k[1 : len(k)-1], nil
	}
	if k == "" {
		return "", errors.New("empty TOML key")
	}
	for i := 0; i < len(k); i++ {
		if !isBareKeyChar(k[i]) {
			return "", fmt.Errorf("invalid TOML key %q", k)
		}
	}
	return k, nil
}

func isBareKeyChar(ch byte) bool {
	return (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch == '_' || ch == '-'
}

func findClosingBasicQuote(s string, start int) int {
	esc := false
	for i := start; i < len(s); i++ {
		if esc {
			esc = false
			continue
		}
		if s[i] == '\\' {
			esc = true
			continue
		}
		if s[i] == '"' {
			return i
		}
	}
	return -1
}

func isArrayBalanced(text string) bool {
	depth, inBasic, inLiteral, esc := 0, false, false, false
	for i := 0; i < len(text); i++ {
		ch := text[i]
		if inBasic {
			if esc {
				esc = false
			} else if ch == '\\' {
				esc = true
			} else if ch == '"' {
				inBasic = false
			}
			continue
		}
		if inLiteral {
			if ch == '\'' {
				inLiteral = false
			}
			continue
		}
		switch ch {
		case '"':
			inBasic = true
		case '\'':
			inLiteral = true
		case '#':
			nl := strings.IndexByte(text[i:], '\n')
			if nl < 0 {
				return false
			}
			i += nl
		case '[':
			depth++
		case ']':
			depth--
			if depth == 0 {
				return true
			}
		}
	}
	return false
}

func parseStringArray(raw string) ([]string, error) {
	items := []string{}
	i := 1
	for i < len(raw) {
		for i < len(raw) && (raw[i] == ' ' || raw[i] == '\t' || raw[i] == '\r' || raw[i] == '\n') {
			i++
		}
		if i < len(raw) && raw[i] == '#' {
			nl := strings.IndexByte(raw[i:], '\n')
			if nl < 0 {
				break
			}
			i += nl + 1
			continue
		}
		if i >= len(raw) {
			return nil, errors.New("unterminated TOML array")
		}
		if raw[i] == ']' {
			if trailing := strings.TrimSpace(StripComment(raw[i+1:])); trailing != "" {
				return nil, fmt.Errorf("unexpected trailing tokens after array: %s", trailing)
			}
			return items, nil
		}
		var elem string
		switch raw[i] {
		case '"':
			end := findClosingBasicQuote(raw, i+1)
			if end < 0 {
				return nil, errors.New("unterminated string in TOML array")
			}
			unq, err := strconv.Unquote(raw[i : end+1])
			if err != nil {
				return nil, err
			}
			elem = unq
			i = end + 1
		case '\'':
			end := strings.IndexByte(raw[i+1:], '\'')
			if end < 0 {
				return nil, errors.New("unterminated literal string in TOML array")
			}
			elem = raw[i+1 : i+1+end]
			i += end + 2
		default:
			return nil, fmt.Errorf("expected string element in TOML array near %q", raw[i:])
		}
		items = append(items, elem)
		for i < len(raw) && (raw[i] == ' ' || raw[i] == '\t' || raw[i] == '\r' || raw[i] == '\n') {
			i++
		}
		if i < len(raw) && raw[i] == '#' {
			nl := strings.IndexByte(raw[i:], '\n')
			if nl < 0 {
				return nil, errors.New("unterminated TOML array")
			}
			i += nl + 1
			for i < len(raw) && (raw[i] == ' ' || raw[i] == '\t' || raw[i] == '\r' || raw[i] == '\n') {
				i++
			}
		}
		if i < len(raw) && raw[i] == ',' {
			i++
			continue
		}
		if i < len(raw) && raw[i] == ']' {
			continue
		}
		return nil, fmt.Errorf("expected ',' or ']' in TOML array near %q", raw[i:])
	}
	return nil, errors.New("unterminated TOML array")
}

func parseScalar(raw string) (any, error) {
	v := strings.TrimSpace(raw)
	if v == "true" {
		return true, nil
	}
	if v == "false" {
		return false, nil
	}
	if strings.HasPrefix(v, `"`) {
		end := findClosingBasicQuote(v, 1)
		if end < 0 {
			return nil, errors.New("unterminated basic string")
		}
		if rest := strings.TrimSpace(v[end+1:]); rest != "" {
			return nil, fmt.Errorf("unexpected trailing content after string: %s", rest)
		}
		return strconv.Unquote(v[:end+1])
	}
	if strings.HasPrefix(v, `'`) {
		end := strings.IndexByte(v[1:], '\'')
		if end < 0 {
			return nil, errors.New("unterminated literal string")
		}
		if rest := strings.TrimSpace(v[end+2:]); rest != "" {
			return nil, fmt.Errorf("unexpected trailing content after literal string: %s", rest)
		}
		return v[1 : end+1], nil
	}
	clean := strings.ReplaceAll(v, "_", "")
	if clean != "" {
		if f, err := strconv.ParseFloat(clean, 64); err == nil && f == f {
			return f, nil
		}
	}
	return nil, fmt.Errorf("unsupported TOML value %q", v)
}

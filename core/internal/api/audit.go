// Core API handlers for ledger.query and audit.export
// (docs/spec/05-design.md section 2.2, docs/spec/01-prd.md E22-S02).
package api

import (
	"bytes"
	"context"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"time"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/ledger"
)

const maxInlineExportBytes = 1 << 20 // 1 MiB inline cap (well below MaxLineBytes = 4 MiB)

// LedgerQueryParams are the parameters for ledger.query (E22-S02).
// Since and Until are RFC 3339 (or RFC 3339Nano) timestamps, inclusive.
type LedgerQueryParams struct {
	Actor     string   `json:"actor,omitempty"`
	Types     []string `json:"types,omitempty"`
	AgentID   string   `json:"agent_id,omitempty"`
	SessionID string   `json:"session_id,omitempty"`
	Since     string   `json:"since,omitempty"`
	Until     string   `json:"until,omitempty"`
	AfterSeq  int64    `json:"after_seq,omitempty"`
	Limit     int      `json:"limit,omitempty"`
	EventIDs  []string `json:"event_ids,omitempty"`
}

// LedgerQueryResult is the result of ledger.query (E22-S02).
type LedgerQueryResult struct {
	Events       []EventRecord `json:"events"`
	NextAfterSeq int64         `json:"next_after_seq,omitempty"`
	HasMore      bool          `json:"has_more"`
}

// AuditExportParams are the parameters for audit.export (E22-S02).
// Format is "csv" or "json" (JSON lines; default "json"). Since and Until are RFC 3339 timestamps.
type AuditExportParams struct {
	Format    string   `json:"format,omitempty"`
	Actor     string   `json:"actor,omitempty"`
	Types     []string `json:"types,omitempty"`
	AgentID   string   `json:"agent_id,omitempty"`
	SessionID string   `json:"session_id,omitempty"`
	Since     string   `json:"since,omitempty"`
	Until     string   `json:"until,omitempty"`
	AfterSeq  int64    `json:"after_seq,omitempty"`
	Limit     int      `json:"limit,omitempty"`
}

// AuditExportRow is one JSON-lines record emitted by audit.export with format "json".
type AuditExportRow struct {
	Seq       int64           `json:"seq"`
	TS        string          `json:"ts"`
	Kind      string          `json:"kind"`
	Actor     string          `json:"actor"`
	OSUser    string          `json:"os_user"`
	AgentID   string          `json:"agent_id"`
	SessionID string          `json:"session_id"`
	Digest    string          `json:"digest"`
	Summary   string          `json:"summary"`
	Payload   json.RawMessage `json:"payload,omitempty"`
}

// AuditExportResult is the result of audit.export (E22-S02).
// BlobRef is set whenever Server.Blobs is configured; Data is included inline up to 1 MiB.
type AuditExportResult struct {
	Format  string `json:"format"`
	Count   int    `json:"count"`
	BlobRef string `json:"blob_ref,omitempty"`
	Data    string `json:"data,omitempty"`
}

func parseRFC3339Param(field, raw string) (*time.Time, *errs.Error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return nil, nil
	}
	t, err := time.Parse(time.RFC3339Nano, s)
	if err != nil {
		t, err = time.Parse(time.RFC3339, s)
		if err != nil {
			return nil, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("invalid %s timestamp %q (expected RFC 3339)", field, raw))
		}
	}
	return &t, nil
}

func (s *Server) toRedactedEventRecord(ev ledger.Event) EventRecord {
	rec := toEventRecord(ev)
	if s.Redact == nil {
		return rec
	}
	if len(rec.Payload) > 0 {
		redacted := s.Redact(rec.Payload)
		if json.Valid(redacted) {
			rec.Payload = json.RawMessage(redacted)
		} else {
			quoted, _ := json.Marshal(string(redacted))
			rec.Payload = json.RawMessage(quoted)
		}
	}
	if len(rec.PayloadCT) > 0 {
		rec.PayloadCT = s.Redact(rec.PayloadCT)
	}
	return rec
}

func buildQueryFilter(afterSeq int64, limit int, actor string, types []string, agentID, sessionID, sinceRaw, untilRaw string) (ledger.QueryFilter, *errs.Error) {
	if afterSeq < 0 {
		return ledger.QueryFilter{}, errs.New(errs.E_BAD_REQUEST, "after_seq must not be negative")
	}
	if limit < 0 {
		return ledger.QueryFilter{}, errs.New(errs.E_BAD_REQUEST, "limit must not be negative")
	}
	since, errObj := parseRFC3339Param("since", sinceRaw)
	if errObj != nil {
		return ledger.QueryFilter{}, errObj
	}
	until, errObj := parseRFC3339Param("until", untilRaw)
	if errObj != nil {
		return ledger.QueryFilter{}, errObj
	}
	if since != nil && until != nil && since.After(*until) {
		return ledger.QueryFilter{}, errs.New(errs.E_BAD_REQUEST, "since must not be after until")
	}
	return ledger.QueryFilter{
		Actor:     actor,
		Types:     types,
		AgentIDs:  agentVariants(strings.TrimPrefix(agentID, "agent:")),
		SessionID: sessionID,
		Since:     since,
		Until:     until,
		AfterSeq:  afterSeq,
	}, nil
}

func applyAgentPrincipal(qf *ledger.QueryFilter, principal, agentFilter, verb string) *errs.Error {
	callerClass, _ := ClassifyPrincipal(principal)
	if callerClass == PermAgent {
		callerAgentID := strings.TrimPrefix(principal, "agent:")
		if agentFilter != "" {
			if strings.TrimPrefix(agentFilter, "agent:") != callerAgentID {
				return errs.New(errs.E_FORBIDDEN, fmt.Sprintf("agent principal %q cannot %s events for agent %q", principal, verb, agentFilter))
			}
			qf.AgentIDs = agentVariants(callerAgentID)
		} else {
			qf.PrincipalOrAgent = agentVariants(callerAgentID)
		}
	} else if agentFilter != "" {
		qf.AgentIDs = agentVariants(strings.TrimPrefix(agentFilter, "agent:"))
	}
	return nil
}

func (s *Server) handleLedgerQuery(ctx context.Context, principal, method string, rawParams json.RawMessage) (any, int, *errs.Error) {
	if s.Ledger == nil {
		return nil, rpcCodeServerError, errs.New(errs.E_UNAVAILABLE, "ledger writer is not configured")
	}

	var params LedgerQueryParams
	if e := decodeParams(method, rawParams, &params, paramsOptional); e != nil {
		return nil, rpcCodeInvalidParams, e
	}
	qf, errObj := buildQueryFilter(params.AfterSeq, params.Limit, params.Actor, params.Types, params.AgentID, params.SessionID, params.Since, params.Until)
	if errObj != nil {
		return nil, rpcCodeInvalidParams, errObj
	}
	limit := params.Limit
	if limit == 0 || limit > MaxReadLimit {
		limit = MaxReadLimit
	}
	qf.Limit = limit
	qf.EventIDs = params.EventIDs
	if errObj := applyAgentPrincipal(&qf, principal, params.AgentID, "query"); errObj != nil {
		return nil, rpcCodeServerError, errObj
	}

	res, err := s.Ledger.Query(ctx, qf)
	if err != nil {
		return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, err.Error())
	}

	out := make([]EventRecord, 0, len(res.Events))
	for _, ev := range res.Events {
		out = append(out, s.toRedactedEventRecord(ev))
	}
	return LedgerQueryResult{
		Events:       out,
		NextAfterSeq: res.NextAfterSeq,
		HasMore:      res.HasMore,
	}, 0, nil
}

func agentVariants(slug string) []string {
	if slug == "" {
		return nil
	}
	return []string{slug, "agent:" + slug}
}

func (s *Server) handleAuditExport(ctx context.Context, _, method string, rawParams json.RawMessage) (any, int, *errs.Error) {
	if s.Ledger == nil {
		return nil, rpcCodeServerError, errs.New(errs.E_UNAVAILABLE, "ledger writer is not configured")
	}

	var params AuditExportParams
	if e := decodeParams(method, rawParams, &params, paramsOptional); e != nil {
		return nil, rpcCodeInvalidParams, e
	}
	qf, errObj := buildQueryFilter(params.AfterSeq, params.Limit, params.Actor, params.Types, params.AgentID, params.SessionID, params.Since, params.Until)
	if errObj != nil {
		return nil, rpcCodeInvalidParams, errObj
	}

	format := strings.ToLower(strings.TrimSpace(params.Format))
	switch format {
	case "", "json", "jsonl":
		format = "json"
	case "csv":
	default:
		return nil, rpcCodeInvalidParams, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("unsupported audit.export format %q (expected csv or json)", params.Format))
	}

	var buf bytes.Buffer
	var cw *csv.Writer
	var enc *json.Encoder
	if format == "csv" {
		cw = csv.NewWriter(&buf)
		if err := cw.Write([]string{"seq", "ts", "kind", "actor", "os_user", "agent_id", "session_id", "digest", "summary"}); err != nil {
			return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, err.Error())
		}
	} else {
		enc = json.NewEncoder(&buf)
		enc.SetEscapeHTML(false)
	}

	cursor := params.AfterSeq + 1
	count := 0
	for {
		pageLimit := MaxReadLimit
		if params.Limit > 0 {
			remaining := params.Limit - count
			if remaining <= 0 {
				break
			}
			if remaining < pageLimit {
				pageLimit = remaining
			}
		}

		evs, next, err := s.Ledger.Page(ctx, qf, cursor, pageLimit)
		if err != nil {
			return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, err.Error())
		}
		for _, ev := range evs {
			row := s.buildAuditExportRow(ev)
			if format == "csv" {
				rec := []string{
					strconv.FormatInt(row.Seq, 10),
					row.TS,
					row.Kind,
					row.Actor,
					row.OSUser,
					row.AgentID,
					row.SessionID,
					row.Digest,
					row.Summary,
				}
				if err := cw.Write(rec); err != nil {
					return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, err.Error())
				}
			} else {
				if err := enc.Encode(row); err != nil {
					return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, err.Error())
				}
			}
			count++
		}
		if next == 0 {
			break
		}
		cursor = next
	}
	if cw != nil {
		cw.Flush()
		if err := cw.Error(); err != nil {
			return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, err.Error())
		}
	}

	outBytes := buf.Bytes()
	if s.Redact != nil && len(outBytes) > 0 {
		outBytes = s.Redact(outBytes)
	}

	result := AuditExportResult{
		Format: format,
		Count:  count,
	}
	if s.Blobs != nil {
		h, err := s.Blobs.Put(bytes.NewReader(outBytes))
		if err != nil {
			return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, err.Error())
		}
		result.BlobRef = h.String()
	}
	if len(outBytes) <= maxInlineExportBytes {
		result.Data = string(outBytes)
	} else if s.Blobs == nil {
		return nil, rpcCodeServerError, errs.New(errs.E_CAP_REACHED, "audit export exceeds inline size limit and no blob store is configured")
	}

	return result, 0, nil
}

func (s *Server) buildAuditExportRow(ev ledger.Event) AuditExportRow {
	var redactedPayload []byte
	if len(ev.Payload) > 0 {
		redactedPayload = ev.Payload
		if s.Redact != nil {
			redactedPayload = s.Redact(redactedPayload)
		}
	}

	var payloadObj map[string]any
	var jsonPayload json.RawMessage
	if ev.KeyID != "" {
		jsonPayload = json.RawMessage(`"[encrypted]"`)
	} else if len(redactedPayload) > 0 {
		if json.Valid(redactedPayload) {
			jsonPayload = json.RawMessage(redactedPayload)
			_ = json.Unmarshal(redactedPayload, &payloadObj)
		} else {
			quoted, _ := json.Marshal(string(redactedPayload))
			jsonPayload = json.RawMessage(quoted)
		}
	}

	auditObj, _ := payloadObj["audit"].(map[string]any)
	actor := ev.Principal
	if actor == "" {
		actor = strField(auditObj, "actor")
	}
	osUser := firstNonEmpty(strField(auditObj, "os_user"), strField(payloadObj, "os_user"))
	agentID := firstNonEmpty(ev.AgentID, strField(payloadObj, "agent_id"))
	sessionID := firstNonEmpty(ev.SessionID, strField(payloadObj, "session_id"))
	digest := firstNonEmpty(strField(auditObj, "action_digest"), strField(payloadObj, "digest"))

	summary := summarizeAuditEvent(ev, payloadObj)
	if s.Redact != nil && summary != "" {
		summary = string(s.Redact([]byte(summary)))
	}

	return AuditExportRow{
		Seq:       ev.Seq,
		TS:        ev.TS,
		Kind:      ev.Kind,
		Actor:     actor,
		OSUser:    osUser,
		AgentID:   agentID,
		SessionID: sessionID,
		Digest:    digest,
		Summary:   summary,
		Payload:   jsonPayload,
	}
}

func strField(m map[string]any, key string) string {
	if m == nil {
		return ""
	}
	v, ok := m[key]
	if !ok || v == nil {
		return ""
	}
	s, ok := v.(string)
	if ok {
		return s
	}
	return fmt.Sprint(v)
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if v != "" {
			return v
		}
	}
	return ""
}

func summarizeAuditEvent(ev ledger.Event, p map[string]any) string {
	var parts []string
	switch ev.Kind {
	case events.KindEscalation:
		parts = appendNonEmpty(parts, kv("id", strField(p, "escalation_id")), kv("op", strField(p, "op")), kv("state", strField(p, "state")))
	case events.KindApprovalRequested, events.KindApprovalDecided, events.KindApprovalExpired:
		parts = appendNonEmpty(parts, kv("request", strField(p, "request_id")), kv("risk", strField(p, "risk")), kv("approver", strField(p, "approver")), kv("reason", strField(p, "reason")))
	case events.KindGrantUsed:
		parts = appendNonEmpty(parts, kv("grant", strField(p, "grant_id")), kv("exe", strField(p, "exe")), kv("exit", strField(p, "exit_code")))
	case events.KindPolicyDecision:
		parts = appendNonEmpty(parts, kv("action", strField(p, "action")), kv("decision", strField(p, "decision")))
	case events.KindBudgetState:
		parts = appendNonEmpty(parts, kv("period", strField(p, "period")), kv("state", strField(p, "state")), kv("spent", strField(p, "spent_usd")), kv("limit", strField(p, "limit_usd")))
	case events.KindFallback:
		parts = appendNonEmpty(parts, kv("lane", strField(p, "lane")), kv("from", strField(p, "from")), kv("to", strField(p, "to")), kv("class", strField(p, "class")))
	case events.KindCheckpoint:
		parts = appendNonEmpty(parts, kv("id", strField(p, "checkpoint_id")), kv("op", strField(p, "op")))
	case events.KindCronJob, events.KindCronRun:
		parts = appendNonEmpty(parts, kv("job", strField(p, "job_id")), kv("outcome", strField(p, "outcome")))
	case events.KindStopSet, events.KindStopCleared:
		parts = appendNonEmpty(parts, kv("scope", strField(p, "scope")), kv("by", strField(p, "by")))
	case events.KindSecretUsed, events.KindSecretChanged:
		parts = appendNonEmpty(parts, kv("name", strField(p, "name")), kv("scope", strField(p, "scope")), kv("op", strField(p, "op")))
	case events.KindPolicyPublished, events.KindPolicyApplied:
		parts = appendNonEmpty(parts, kv("version", strField(p, "version")), kv("by", strField(p, "by")))
	case events.KindToolCall:
		parts = appendNonEmpty(parts, kv("tool", strField(p, "tool")))
	default:
		if ev.KeyID != "" {
			parts = append(parts, "[encrypted]")
		} else if ev.BlobRef != "" {
			parts = append(parts, kv("blob", ev.BlobRef))
		}
	}
	if len(parts) == 0 {
		return ev.Kind
	}
	s := strings.Join(parts, " ")
	s = strings.NewReplacer("\r", " ", "\n", " ").Replace(s)
	if len(s) > 256 {
		s = s[:256]
	}
	return s
}

func kv(k, v string) string {
	if v == "" {
		return ""
	}
	return k + "=" + v
}

func appendNonEmpty(dst []string, items ...string) []string {
	for _, it := range items {
		if it != "" {
			dst = append(dst, it)
		}
	}
	return dst
}

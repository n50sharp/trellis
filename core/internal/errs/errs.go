// Package errs implements the shared v1 error enum and Error type as specified
// in docs/spec/05-design.md section 5.1 (schema/v1/errors.json).
package errs

// Code is an alias for string representing a v1 error code from design 5.1.
type Code = string

// Shared v1 error codes (docs/spec/05-design.md section 5.1).
const (
	E_BAD_REQUEST     = "E_BAD_REQUEST"
	E_UNAUTHENTICATED = "E_UNAUTHENTICATED"
	E_FORBIDDEN       = "E_FORBIDDEN"
	E_POLICY_FORBID   = "E_POLICY_FORBID"
	E_POLICY_ASK      = "E_POLICY_ASK"
	E_HARDLINE        = "E_HARDLINE"
	E_NOT_FOUND       = "E_NOT_FOUND"
	E_CONFLICT        = "E_CONFLICT"
	E_EXPIRED         = "E_EXPIRED"
	E_STALE_EPOCH     = "E_STALE_EPOCH"
	E_BAD_SIGNATURE   = "E_BAD_SIGNATURE"
	E_UNAVAILABLE     = "E_UNAVAILABLE"
	E_TIMEOUT         = "E_TIMEOUT"
	E_RATE_LIMITED    = "E_RATE_LIMITED"
	E_CAP_REACHED     = "E_CAP_REACHED"
	E_STOPPED         = "E_STOPPED"
	E_DEGRADED        = "E_DEGRADED"
	E_PROVIDER        = "E_PROVIDER"
	E_INTERNAL        = "E_INTERNAL"
	E_UNKNOWN         = "E_UNKNOWN"
)

// CamelCase aliases for callers preferring Go MixedCaps style.
const (
	EBadRequest      = E_BAD_REQUEST
	EUnauthenticated = E_UNAUTHENTICATED
	EForbidden       = E_FORBIDDEN
	EPolicyForbid    = E_POLICY_FORBID
	EPolicyAsk       = E_POLICY_ASK
	EHardline        = E_HARDLINE
	ENotFound        = E_NOT_FOUND
	EConflict        = E_CONFLICT
	EExpired         = E_EXPIRED
	EStaleEpoch      = E_STALE_EPOCH
	EBadSignature    = E_BAD_SIGNATURE
	EUnavailable     = E_UNAVAILABLE
	ETimeout         = E_TIMEOUT
	ERateLimited     = E_RATE_LIMITED
	ECapReached      = E_CAP_REACHED
	EStopped         = E_STOPPED
	EDegraded        = E_DEGRADED
	EProvider        = E_PROVIDER
	EInternal        = E_INTERNAL
	EUnknown         = E_UNKNOWN
)

// Error is the structured error returned across core API, aux API and fleet replies.
type Error struct {
	Code      string `json:"code"`
	Message   string `json:"message"`
	Retryable bool   `json:"retryable"`
}

// Error implements the standard error interface on both value and pointer receivers.
func (e Error) Error() string {
	if e.Code == "" {
		return e.Message
	}
	if e.Message == "" {
		return e.Code
	}
	return e.Code + ": " + e.Message
}

// Spec describes an error code's meaning and retry behavior from design 5.1.
type Spec struct {
	Code      string
	Meaning   string
	Retry     string
	Retryable bool
}

var orderedSpecs = []Spec{
	{
		Code:      E_BAD_REQUEST,
		Meaning:   "Schema validation failed; details has JSON Pointer paths",
		Retry:     "No",
		Retryable: false,
	},
	{
		Code:      E_UNAUTHENTICATED,
		Meaning:   "Caller identity not established",
		Retry:     "No",
		Retryable: false,
	},
	{
		Code:      E_FORBIDDEN,
		Meaning:   "Principal may not call this method or touch this resource",
		Retry:     "No",
		Retryable: false,
	},
	{
		Code:      E_POLICY_FORBID,
		Meaning:   "Cedar forbid; policy_ids included",
		Retry:     "No",
		Retryable: false,
	},
	{
		Code:      E_POLICY_ASK,
		Meaning:   "Needs approval; request_id included",
		Retry:     "Wait for decision",
		Retryable: false,
	},
	{
		Code:      E_HARDLINE,
		Meaning:   "Hard-line list match",
		Retry:     "No",
		Retryable: false,
	},
	{
		Code:      E_NOT_FOUND,
		Meaning:   "Id unknown",
		Retry:     "No",
		Retryable: false,
	},
	{
		Code:      E_CONFLICT,
		Meaning:   "Idempotency key or version conflict; existing id returned",
		Retry:     "No",
		Retryable: false,
	},
	{
		Code:      E_EXPIRED,
		Meaning:   "Grant, lease, token or request past expiry",
		Retry:     "No",
		Retryable: false,
	},
	{
		Code:      E_STALE_EPOCH,
		Meaning:   "Lower epoch or foreign realm",
		Retry:     "No; log and alert",
		Retryable: false,
	},
	{
		Code:      E_BAD_SIGNATURE,
		Meaning:   "Signature or hash mismatch",
		Retry:     "No; log and alert",
		Retryable: false,
	},
	{
		Code:      E_UNAVAILABLE,
		Meaning:   "Peer or overlord unreachable; queued if queued: true",
		Retry:     "Yes, backoff",
		Retryable: true,
	},
	{
		Code:      E_TIMEOUT,
		Meaning:   "Deadline passed",
		Retry:     "Yes, if the call is replay-safe",
		Retryable: true,
	},
	{
		Code:      E_RATE_LIMITED,
		Meaning:   "Local or provider rate limit; retry_after_s",
		Retry:     "Yes, after the delay",
		Retryable: true,
	},
	{
		Code:      E_CAP_REACHED,
		Meaning:   "Task or budget cap; task paused",
		Retry:     "No; ask the owner",
		Retryable: false,
	},
	{
		Code:      E_STOPPED,
		Meaning:   "Emergency stop or pause in force",
		Retry:     "No",
		Retryable: false,
	},
	{
		Code:      E_DEGRADED,
		Meaning:   "Orphan mode or no policy bundle prevents this action",
		Retry:     "Wait",
		Retryable: false,
	},
	{
		Code:      E_PROVIDER,
		Meaning:   "Model provider error; class is one of retry, compress, rotate_credential, fallback, abort (E20-S01)",
		Retry:     "Per class",
		Retryable: false,
	},
	{
		Code:      E_INTERNAL,
		Meaning:   "Bug; full error chain logged; never shown as success",
		Retry:     "No; alert",
		Retryable: false,
	},
	{
		Code:      E_UNKNOWN,
		Meaning:   "Peer returned a code this version does not know",
		Retry:     "No; fail loud, park the task",
		Retryable: false,
	},
}

var specsByCode = func() map[string]Spec {
	m := make(map[string]Spec, len(orderedSpecs))
	for _, s := range orderedSpecs {
		m[s.Code] = s
	}
	return m
}()

// New constructs an *Error with the default Retryable flag and meaning fallback for code.
func New(code, message string) *Error {
	spec, ok := specsByCode[code]
	if !ok {
		if message == "" {
			message = specsByCode[E_UNKNOWN].Meaning
		}
		return &Error{
			Code:      code,
			Message:   message,
			Retryable: false,
		}
	}
	if message == "" {
		message = spec.Meaning
	}
	return &Error{
		Code:      code,
		Message:   message,
		Retryable: spec.Retryable,
	}
}

// IsRetryable reports whether the error code is retryable by default according to design 5.1.
func IsRetryable(code string) bool {
	return specsByCode[code].Retryable
}

// Meaning returns the specification meaning string for code, or empty string if unknown.
func Meaning(code string) string {
	return specsByCode[code].Meaning
}

// Valid reports whether code is a defined v1 error code.
func Valid(code string) bool {
	_, ok := specsByCode[code]
	return ok
}

// IsValidCode reports whether code is a defined v1 error code.
func IsValidCode(code string) bool {
	return Valid(code)
}

// Specs returns a copy of all v1 error specifications in canonical table order.
func Specs() []Spec {
	out := make([]Spec, len(orderedSpecs))
	copy(out, orderedSpecs)
	return out
}

// AllCodes returns all v1 error codes in specification order.
func AllCodes() []string {
	out := make([]string, len(orderedSpecs))
	for i, s := range orderedSpecs {
		out[i] = s.Code
	}
	return out
}

// AllSpecs returns a copy of the v1 error code specification map keyed by error code.
func AllSpecs() map[string]Spec {
	out := make(map[string]Spec, len(specsByCode))
	for k, v := range specsByCode {
		out[k] = v
	}
	return out
}

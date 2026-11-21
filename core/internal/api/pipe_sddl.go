package api

// PipeSDDL is the security descriptor of every core named pipe (docs/spec/05-design.md
// section 2.1): a protected DACL (no inherited entries) granting Generic All only to SYSTEM
// (SY) and sid, which is a user SID or a well-known alias such as BA (Administrators) for
// the admin pipe. It lives in a platform-neutral file so its exact string is tested on Linux.
func PipeSDDL(sid string) string {
	return "D:P(A;;GA;;;SY)(A;;GA;;;" + sid + ")"
}

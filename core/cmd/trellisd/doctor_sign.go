// T144 (spec 011 design decision 8, docs/spec/03-architecture.md 3.4): doctor checks that the running exe is
// Authenticode-signed, so antivirus rules keyed to its path and signer stick.
package main

import (
	"fmt"
	"os"
)

const signFix = "trellisd.exe is not Authenticode-signed: antivirus rules keyed to its path and signer will not stick; install the signed release (see docs/setup.md)"

// verifySigFn reports the signer subject of the exe at path, or an error when it is unsigned or untrusted.
type verifySigFn func(path string) (signer string, err error)

func checkSignature(path string, verify verifySigFn) doctorCheck {
	if verify == nil {
		verify = verifyExeSignature
	}
	signer, err := verify(path)
	switch {
	case err == errSignNA:
		return doctorCheck{Name: "signature", OK: true, Detail: "not applicable on this OS"}
	case err != nil:
		return doctorCheck{Name: "signature", Detail: fmt.Sprintf("%s: %v", path, err), Fix: signFix}
	}
	return doctorCheck{Name: "signature", OK: true, Detail: "signed by " + signer}
}

func runningExe() string {
	p, _ := os.Executable()
	return p
}

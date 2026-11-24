// serveGate installs the T1/T2 gate on srv (spec 011 T135 stub; T137 fills it). Until then gate.run and
// gate.report answer E_UNAVAILABLE.
package main

import "trellis.dev/core/internal/api"

func serveGate(srv *api.Server, stateDir string) error { return nil }

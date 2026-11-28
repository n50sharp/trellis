---
title: "front door https on the MagicDNS name, blank api, ext upgrade"
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_0f4c3b68
cost: { minutes: 12, tokens: 110729 }
id: l-297dd464
scope: repo
status: active
src: agent
---

Decided: tailnet.CertSource (optional Node capability; tsnet via LocalClient.Status CertDomains + GetCertificate, fake via EnableHTTPS self-signed) feeds fleetd.serveFrontDoor (frontdoor_tls.go). One sniffing listener on :4443 and best-effort :443 serves TLS (first byte 0x16) or plain http; plain http GET/HEAD with Accept text/html is 308-redirected to https, API calls over plain http still work so old paired extensions keep running. RealmStatus.FrontURL/HTTPSNote carry the https base and the 'enable HTTPS Certificates' note; invite.go getBase prints https install lines from FrontURL. Extension: normalizeNodeOrigin makes bare non-loopback hosts https; pairWithNode upgrades an http non-loopback origin to https and falls back to http. D15: SetupProvider treats blank api as openai-completions and strips /v1. Ruled out: ListenTLS (tsnet LetsEncrypt per call, no clean disabled-HTTPS detection). Watch out: CertSource is lost if a wrapper embeds the tailnet.Node interface; unowned files still print http (cmd/trellisd/setup.go claim URL, doctor_checks.go, fleet.go --get-url); outbound getJSON/postJSON between nodes still use http on :4443.

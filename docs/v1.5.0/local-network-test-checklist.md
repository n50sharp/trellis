# Kheira v1.5.0 local network test checklist

Source: [ax20-tailscale-optional.md](ax20-tailscale-optional.md), "Test on a real local network". The screen numbers are
those of [ax20-screens.html](ax20-screens.html). The guide is [INSTALL-WINDOWS.md](../INSTALL-WINDOWS.md), part 8.

**Nothing here has been run.** Do not run without Cheng's go-ahead. Write the outcome in the **Result** column.

Needs: main machine A (Windows 11), machine B (Windows 11), a phone P (an iPhone for LN8, an Android phone for LN9), one
home router, and no Tailscale on A or B.

| | Do | Expect | Result |
|---|---|---|---|
| LN1 | A: install from an Administrator window, the question answered 2 | The closing text of screen 2a; `[fleet] network = "local"`; two firewall rules, private and domain networks only. From a normal window: screen 3e, nothing installed | |
| LN2 | A: open the link (by name) in Edge | No warning; "This browser is now signed in"; Welcome after Continue. `https://localhost:4443` and `https://127.0.0.1:4443` are refused | |
| LN3 | A: open the same link again | Screen 4c (the link is dead) | |
| LN4 | B's browser: open A by name, no code | The browser's warning; the fingerprint it shows is the one under Add a device on A; then the sign-in page and nothing else; `/mission/api/team` answers 401 | |
| LN5 | A: Add a device; B: type the code | B is signed in; A shows the new-device note | |
| LN6 | B: a wrong code five times, then the right one | "This code does not work any more"; a new code works | |
| LN7 | B: the Windows certificate steps | The thumbprint Windows shows is the one on the page; no warning afterwards in Edge and Chrome; Firefox noted as seen | |
| LN8 | P (iPhone): warning (note how the fingerprint is reached), sign in by code, then the two-place certificate steps | No warning; Talk hears the microphone. Note what Talk does **before** the steps | |
| LN9 | P (Android): the same as LN8 | The same; note whether the phone finds the name `.local`, the menu names, and the standing "monitored" note | |
| LN10 | A: Remove P while P has Operate open | P's picture stops at once; P's next click lands on the sign-in page | |
| LN11 | A: Add machine; run the line on B | "joined" within 60 s; B is Joined on Team; a mission step runs on B | |
| LN12 | Run the same line on B again, and on a third machine | Refused: the invite was used | |
| LN13 | Give A a new address in the router, restart A | B is connected again within 2 minutes by name; Team shows screen 8c; a device signed in **by name** is still signed in and shows no warning; a device signed in **by the old address** lands on the sign-in page (7a) at the new address and needs a new code | |
| LN14 | The same, with the name lookup blocked (hosts file) | B's own page shows screen 11c; `trellisd realm set-address` brings it back within a minute, with no restart | |
| LN15 | Switch A off for 10 minutes while B works | B says "cannot reach"; B's work is delivered when A is back | |
| LN16 | A second main machine C with its own local group on the same router | Both groups run; B stays with A | |
| LN17 | From B: `curl http://A:4443/mission/`, `curl http://A:4443/ca.crt`, `curl -k https://A:4443/ops/owner/devices`, `curl -k https://A:4443/v1/realm` | A redirect, a 400, a 401, a refusal; never content | |
| LN18 | From a guest Wi-Fi or another range | No answer on 4443 and 4222 | |
| LN19 | A: `trellisd setup --sign-out-all`, then the new link | Every device is out, their open pages too; A is the owner again; missions and machines untouched | |
| LN20 | A: a page on another site posts to `https://A:4443/ops/stop` | Refused; no stop | |
| LN21 | A: uninstall | Rules and trusted certificate gone; `-Check` reports nothing left | |
| LN22 | A Tailscale group upgraded to the same build (Ryzen and effibit01, only on Cheng's word) | No question, no new screen, Team page as before, add-on connected, `core.toml` has no `network` key | |
| LN23 | A: `ping <name of A>.local` on A, on B and from P | Each finds A (the name Windows announces by itself); note every device that does not | |
| LN24 | A: start any small web server on another port of A and open `http://<name of A>.local:<port>` in the signed-in Edge | That server receives no Kheira cookie | |
| LN25 | A: Operate > Connect my browser | The one line of screen 10j; no ticket | |
| LN26 | From B, 200 connections to A's port 4222 that say nothing | Each is closed within 5 seconds; the ledger gains one event, not 200 | |
| LN27 | **Not tried.** Rename A and restart it; open it by the new name; then do the steps of the guide, 8.11 | Before the steps: a certificate error by the new name. After: a new certificate that each device trusts again; B still connected; old trusted certificate removed by hand | |
| LN28 | **Not tried.** Move the network to another range, change `local_subnets`; then do the steps of the guide, 8.11 | Before the steps: a certificate error by name and by address. After: the firewall rules have the new range; each device trusts the new certificate; B connected (with `realm set-address` if it does not find the name) | |

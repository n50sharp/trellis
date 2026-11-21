package api

// Connection takeover for the brokered agent bus (specs/003-m1-agent-thinks plan.md
// "Agent bus (changed 2026-11-21)", docs/spec/05-design.md rows bus.attach / bus.connect,
// schema/v1/aux-api.json transport.agent_bus): after the JSON-RPC response the
// connection stops being core.v1 and becomes a raw byte stream owned by the handler.

import (
	"bufio"
	"context"
	"io"
)

// Takeover is returned by a MethodFunc that wants the connection after its response.
// ServeConn writes the JSON-RPC response for Result, stops reading requests and calls
// Run with the connection; reads come from the same buffered reader (bytes the client
// sent after the request line are not lost), writes go to the connection. ServeConn
// closes the connection when Run returns. Run is called even when writing the response
// failed, so the handler can release what it holds (its reads and writes then fail).
// A takeover response is never cached for request_id replay.
type Takeover struct {
	Result any
	Run    func(ctx context.Context, conn io.ReadWriteCloser)
}

// takeoverConn reads through the request reader and writes straight to the connection.
type takeoverConn struct {
	r *bufio.Reader
	c Conn
}

func (t *takeoverConn) Read(p []byte) (int, error)  { return t.r.Read(p) }
func (t *takeoverConn) Write(p []byte) (int, error) { return t.c.Write(p) }
func (t *takeoverConn) Close() error                { return t.c.Close() }

// runTakeover hands conn to run and closes it afterwards.
func runTakeover(ctx context.Context, conn Conn, br *bufio.Reader, run func(context.Context, io.ReadWriteCloser)) {
	defer conn.Close()
	run(ctx, &takeoverConn{r: br, c: conn})
}

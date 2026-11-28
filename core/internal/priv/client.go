package priv

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"time"
)

// Dialer opens one connection to the helper (a unix socket or a named pipe).
type Dialer func(ctx context.Context) (io.ReadWriteCloser, error)

// RecordFunc is told about every call the core makes and the answer it got, for the ledger.
type RecordFunc func(ctx context.Context, req Request, resp Response, callErr error)

// ErrNoHelper means the helper endpoint is absent or does not speak this protocol version.
var ErrNoHelper = errors.New("privileged helper not available")

// Client is the core's side. One connection per call.
type Client struct {
	Dial   Dialer
	Record RecordFunc
}

// Call sends one request and returns the answer. A refusal comes back as a *RefusedError.
func (c *Client) Call(ctx context.Context, req Request) (Response, error) {
	resp, err := c.call(ctx, req)
	if c.Record != nil {
		c.Record(ctx, req, resp, err)
	}
	return resp, err
}

// RefusedError is a helper answer with ok=false.
type RefusedError struct{ Code, Msg string }

func (e *RefusedError) Error() string { return fmt.Sprintf("privileged helper %s: %s", e.Code, e.Msg) }

func (c *Client) call(ctx context.Context, req Request) (Response, error) {
	if _, hasDeadline := ctx.Deadline(); !hasDeadline {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, 30*time.Second)
		defer cancel()
	}
	conn, err := c.Dial(ctx)
	if err != nil {
		return Response{}, fmt.Errorf("%w: %v", ErrNoHelper, err)
	}
	defer conn.Close()
	b, _ := json.Marshal(req)
	if _, err := conn.Write(append(b, '\n')); err != nil {
		return Response{}, fmt.Errorf("%w: %v", ErrNoHelper, err)
	}
	line, err := bufio.NewReader(io.LimitReader(conn, 1<<16)).ReadBytes('\n')
	if err != nil && !errors.Is(err, io.EOF) {
		return Response{}, fmt.Errorf("%w: %v", ErrNoHelper, err)
	}
	var resp Response
	if err := json.Unmarshal(line, &resp); err != nil {
		return Response{}, fmt.Errorf("%w: unreadable answer", ErrNoHelper)
	}
	if resp.Version != Version {
		return resp, fmt.Errorf("%w: helper speaks protocol %d, core %d", ErrNoHelper, resp.Version, Version)
	}
	if !resp.OK {
		return resp, &RefusedError{Code: resp.Code, Msg: resp.Error}
	}
	return resp, nil
}

// Detect does the version handshake; nil means the helper can be used.
func (c *Client) Detect(ctx context.Context) error {
	_, err := c.Call(ctx, Request{Op: OpHello})
	return err
}

// CreateAccount asks for the OS account name (trellis-a-...).
func (c *Client) CreateAccount(ctx context.Context, name string) (Response, error) {
	return c.Call(ctx, Request{Op: OpAccountCreate, Name: name})
}

// DeleteAccount asks for the OS account to be removed.
func (c *Client) DeleteAccount(ctx context.Context, name string) error {
	_, err := c.Call(ctx, Request{Op: OpAccountDelete, Name: name})
	return err
}

// ApplyACL grants account read or write on path (under the owner's Trellis state dir).
func (c *Client) ApplyACL(ctx context.Context, path, account, rights string) error {
	_, err := c.Call(ctx, Request{Op: OpACLApply, Path: path, Account: account, Rights: rights})
	return err
}

// LaunchAs asks the helper to start the Trellis agent runtime as account (a trellis-a-* OS user) and returns the pid of
// the started process tree root. The helper applies the agent sandbox itself.
func (c *Client) LaunchAs(ctx context.Context, account string, argv, env []string, cwd string) (int, error) {
	resp, err := c.Call(ctx, Request{Op: OpLaunchAs, Account: account, Argv: argv, Env: env, Cwd: cwd})
	return resp.PID, err
}

// StopProcess stops a process the helper started (SIGTERM / SIGKILL, or terminating the Job Object on Windows).
func (c *Client) StopProcess(ctx context.Context, pid int, kill bool) error {
	_, err := c.Call(ctx, Request{Op: OpProcessStop, PID: pid, Kill: kill})
	return err
}

// ProcessState reports whether a helper-started process still runs and, once it exited, its exit code.
func (c *Client) ProcessState(ctx context.Context, pid int) (running bool, exitCode int, err error) {
	resp, err := c.Call(ctx, Request{Op: OpProcessStat, PID: pid})
	return resp.State == "running", resp.ExitCode, err
}

//go:build linux

package main

import (
	"bufio"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"
)

func readProcessMemory() (rssIdleBytes, peakRSSBytes int64, err error) {
	f, err := os.Open("/proc/self/status")
	if err != nil {
		return 0, 0, fmt.Errorf("open /proc/self/status: %w", err)
	}
	defer f.Close()
	return parseProcStatusRSS(f)
}

func parseProcStatusRSS(r io.Reader) (rssIdleBytes, peakRSSBytes int64, err error) {
	var (
		hasRSS bool
		hasHWM bool
	)
	scanner := bufio.NewScanner(r)
	for scanner.Scan() {
		line := scanner.Text()
		switch {
		case strings.HasPrefix(line, "VmRSS:"):
			v, perr := parseProcKBField(line)
			if perr != nil {
				return 0, 0, fmt.Errorf("parse VmRSS: %w", perr)
			}
			rssIdleBytes = v
			hasRSS = true
		case strings.HasPrefix(line, "VmHWM:"):
			v, perr := parseProcKBField(line)
			if perr != nil {
				return 0, 0, fmt.Errorf("parse VmHWM: %w", perr)
			}
			peakRSSBytes = v
			hasHWM = true
		}
	}
	if err := scanner.Err(); err != nil {
		return 0, 0, err
	}
	if !hasRSS || !hasHWM {
		return 0, 0, fmt.Errorf("missing VmRSS (%v) or VmHWM (%v) in /proc/self/status", hasRSS, hasHWM)
	}
	return rssIdleBytes, peakRSSBytes, nil
}

func parseProcKBField(line string) (int64, error) {
	_, rest, ok := strings.Cut(line, ":")
	if !ok {
		return 0, fmt.Errorf("unexpected line %q", line)
	}
	fields := strings.Fields(rest)
	if len(fields) == 0 {
		return 0, fmt.Errorf("empty value in %q", line)
	}
	kb, err := strconv.ParseInt(fields[0], 10, 64)
	if err != nil {
		return 0, err
	}
	return kb * 1024, nil
}

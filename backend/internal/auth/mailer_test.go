package auth

import (
	"bufio"
	"context"
	"fmt"
	"net"
	"strings"
	"testing"
	"time"

	"streamflix-api/internal/config"
)

func TestParseEnvelopeAddress(t *testing.T) {
	cases := []struct {
		in      string
		want    string
		wantErr bool
	}{
		{in: "StreamOS <streamos@urbandevicecare.co.uk>", want: "streamos@urbandevicecare.co.uk"},
		{in: "streamos@urbandevicecare.co.uk", want: "streamos@urbandevicecare.co.uk"},
		{in: "", wantErr: true},
		{in: "bad\r\n@example.com", wantErr: true},
		{in: "not-an-email", wantErr: true},
	}

	for _, tc := range cases {
		got, err := parseEnvelopeAddress(tc.in)
		if (err != nil) != tc.wantErr {
			t.Fatalf("parseEnvelopeAddress(%q) err=%v, wantErr=%v", tc.in, err, tc.wantErr)
		}
		if got != tc.want {
			t.Fatalf("parseEnvelopeAddress(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestBuildOTPMessage(t *testing.T) {
	msg, err := buildOTPMessage("StreamOS <streamos@urbandevicecare.co.uk>", "user@example.com", "482910")
	if err != nil {
		t.Fatalf("buildOTPMessage error: %v", err)
	}
	for _, want := range []string{
		"From: StreamOS <streamos@urbandevicecare.co.uk>\r\n",
		"To: user@example.com\r\n",
		"Subject: Your StreamOS login code\r\n",
		"482910",
		"10 minutes",
	} {
		if !strings.Contains(msg, want) {
			t.Fatalf("message missing %q:\n%s", want, msg)
		}
	}

	if _, err := buildOTPMessage("StreamOS <a@b.com>\r\nBcc: evil@b.com", "user@example.com", "123456"); err == nil {
		t.Fatal("expected CRLF header injection in From to fail")
	}
	if _, err := buildOTPMessage("a@b.com", "user@example.com\nBcc: evil@b.com", "123456"); err == nil {
		t.Fatal("expected LF header injection in To to fail")
	}
}

func TestSendOTPEmailLocalMockSMTP(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	defer ln.Close()

	receivedCh := make(chan string, 1)
	errCh := make(chan error, 1)

	go func() {
		conn, err := ln.Accept()
		if err != nil {
			errCh <- err
			return
		}
		defer conn.Close()
		_ = conn.SetDeadline(time.Now().Add(5 * time.Second))

		writeLine := func(line string) error {
			_, e := fmt.Fprintf(conn, "%s\r\n", line)
			return e
		}
		if err := writeLine("220 mock.smtp ESMTP"); err != nil {
			errCh <- err
			return
		}

		reader := bufio.NewReader(conn)
		var dataBuf strings.Builder
		inData := false
		for {
			line, err := reader.ReadString('\n')
			if err != nil {
				errCh <- err
				return
			}
			trimmed := strings.TrimRight(line, "\r\n")
			if inData {
				if trimmed == "." {
					inData = false
					if err := writeLine("250 2.0.0 Ok"); err != nil {
						errCh <- err
						return
					}
					receivedCh <- dataBuf.String()
					continue
				}
				dataBuf.WriteString(line)
				continue
			}

			upper := strings.ToUpper(trimmed)
			switch {
			case strings.HasPrefix(upper, "EHLO") || strings.HasPrefix(upper, "HELO"):
				_ = writeLine("250-mock.smtp")
				_ = writeLine("250 SIZE 10240000")
			case strings.HasPrefix(upper, "MAIL FROM:"):
				_ = writeLine("250 2.1.0 Ok")
			case strings.HasPrefix(upper, "RCPT TO:"):
				_ = writeLine("250 2.1.5 Ok")
			case upper == "DATA":
				inData = true
				_ = writeLine("354 End data with <CR><LF>.<CR><LF>")
			case upper == "QUIT":
				_ = writeLine("221 2.0.0 Bye")
				return
			default:
				_ = writeLine("502 Command not implemented")
			}
		}
	}()

	host, port, _ := net.SplitHostPort(ln.Addr().String())
	cfg := config.Config{
		SMTPHost: host,
		SMTPPort: port,
		SMTPFrom: "StreamOS <streamos@urbandevicecare.co.uk>",
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	if err := SendOTPEmail(ctx, cfg, "admin@urbandevicecare.co.uk", "739201"); err != nil {
		t.Fatalf("SendOTPEmail error: %v", err)
	}

	select {
	case err := <-errCh:
		t.Fatalf("mock smtp server error: %v", err)
	case body := <-receivedCh:
		if !strings.Contains(body, "739201") {
			t.Fatalf("received DATA did not contain OTP code:\n%s", body)
		}
		if !strings.Contains(body, "To: admin@urbandevicecare.co.uk") {
			t.Fatalf("received DATA missing recipient header:\n%s", body)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for mock SMTP DATA")
	}
}

func TestSendAdminNotificationEmail(t *testing.T) {
	msg, err := buildPlainEmailMessage(
		"StreamOS <streamos@urbandevicecare.co.uk>",
		"admin@urbandevicecare.co.uk",
		"[StreamOS] Missing Episode Hidden: Swallowed Star S4 E12",
		"Missing stream detected for Swallowed Star Season 4 Episode 12.",
	)
	if err != nil {
		t.Fatalf("buildPlainEmailMessage error: %v", err)
	}
	for _, want := range []string{
		"Subject: [StreamOS] Missing Episode Hidden: Swallowed Star S4 E12\r\n",
		"To: admin@urbandevicecare.co.uk\r\n",
		"Swallowed Star Season 4 Episode 12",
	} {
		if !strings.Contains(msg, want) {
			t.Fatalf("admin alert email missing %q:\n%s", want, msg)
		}
	}
}

func TestBuildMultipartEmailMessage(t *testing.T) {
	msg, err := buildMultipartEmailMessage(
		"StreamOS <streamos@urbandevicecare.co.uk>",
		"admin@urbandevicecare.co.uk",
		"[StreamOS] New account awaiting approval",
		"Approve: https://streamos.urbandevicecare.co.uk/api/v1/admin/users/quick-approve?token=abc",
		"<p><a href=\"https://streamos.urbandevicecare.co.uk/api/v1/admin/users/quick-approve?token=abc\">Approve Account</a></p>",
	)
	if err != nil {
		t.Fatalf("buildMultipartEmailMessage error: %v", err)
	}
	for _, want := range []string{
		"multipart/alternative",
		"Content-Type: text/plain; charset=UTF-8",
		"Content-Type: text/html; charset=UTF-8",
		"Approve Account",
		"quick-approve?token=abc",
	} {
		if !strings.Contains(msg, want) {
			t.Fatalf("multipart email missing %q:\n%s", want, msg)
		}
	}
}

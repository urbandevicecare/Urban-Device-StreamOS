package auth

import (
	"context"
	"crypto/tls"
	"fmt"
	"net"
	"net/mail"
	"net/smtp"
	"strings"
	"time"

	"streamflix-api/internal/config"
)

func parseEnvelopeAddress(from string) (string, error) {
	trimmed := strings.TrimSpace(from)
	if trimmed == "" || strings.ContainsAny(trimmed, "\r\n") {
		return "", fmt.Errorf("invalid sender address")
	}
	addr, err := mail.ParseAddress(trimmed)
	if err != nil || addr.Address == "" {
		return "", fmt.Errorf("invalid sender address")
	}
	return addr.Address, nil
}

func buildPlainEmailMessage(fromHeader, toEmail, subject, bodyText string) (string, error) {
	if strings.ContainsAny(fromHeader, "\r\n") || strings.ContainsAny(toEmail, "\r\n") || strings.ContainsAny(subject, "\r\n") {
		return "", fmt.Errorf("invalid header character")
	}
	fromAddr, err := mail.ParseAddress(strings.TrimSpace(fromHeader))
	if err != nil || fromAddr.Address == "" {
		return "", fmt.Errorf("invalid sender address")
	}
	toAddr, err := mail.ParseAddress(strings.TrimSpace(toEmail))
	if err != nil || toAddr.Address == "" {
		return "", fmt.Errorf("invalid recipient address")
	}

	var b strings.Builder
	b.WriteString("From: " + strings.TrimSpace(fromHeader) + "\r\n")
	b.WriteString("To: " + toAddr.Address + "\r\n")
	b.WriteString("Subject: " + strings.TrimSpace(subject) + "\r\n")
	b.WriteString("Date: " + time.Now().UTC().Format(time.RFC1123Z) + "\r\n")
	b.WriteString("MIME-Version: 1.0\r\n")
	b.WriteString("Content-Type: text/plain; charset=UTF-8\r\n")
	b.WriteString("\r\n")
	b.WriteString(bodyText)
	if !strings.HasSuffix(bodyText, "\n") {
		b.WriteString("\r\n")
	}
	return b.String(), nil
}

func buildOTPMessage(fromHeader, toEmail, code string) (string, error) {
	if strings.ContainsAny(code, "\r\n") {
		return "", fmt.Errorf("invalid header character")
	}
	body := "Your StreamOS one-time login code is: " + code + "\r\n\r\n" +
		"This code expires in 10 minutes. If you did not request it, you can ignore this email.\r\n"
	return buildPlainEmailMessage(fromHeader, toEmail, "Your StreamOS login code", body)
}

func deliverSMTPMessage(ctx context.Context, cfg config.Config, toEmail, msg string) error {
	if !cfg.SMTPEnabled() {
		return fmt.Errorf("smtp not configured")
	}
	envelopeFrom, err := parseEnvelopeAddress(cfg.SMTPFrom)
	if err != nil {
		return err
	}
	toParsed, err := mail.ParseAddress(strings.TrimSpace(toEmail))
	if err != nil || toParsed.Address == "" {
		return fmt.Errorf("invalid recipient address")
	}

	addr := net.JoinHostPort(cfg.SMTPHost, cfg.SMTPPort)
	dialer := &net.Dialer{Timeout: 10 * time.Second}
	rawConn, err := dialer.DialContext(ctx, "tcp", addr)
	if err != nil {
		return fmt.Errorf("smtp dial: %w", err)
	}
	if deadline, ok := ctx.Deadline(); ok {
		_ = rawConn.SetDeadline(deadline)
	} else {
		_ = rawConn.SetDeadline(time.Now().Add(20 * time.Second))
	}

	tlsCfg := &tls.Config{
		ServerName:         cfg.SMTPHost,
		MinVersion:         tls.VersionTLS12,
		InsecureSkipVerify: cfg.SMTPInsecureSkipVerify, //nolint:gosec // controlled via SMTP_INSECURE_SKIP_VERIFY for expired/internal mail certs
	}

	var client *smtp.Client
	if cfg.SMTPPort == "465" {
		tlsConn := tls.Client(rawConn, tlsCfg)
		if err := tlsConn.HandshakeContext(ctx); err != nil {
			_ = rawConn.Close()
			return fmt.Errorf("smtp tls handshake: %w", err)
		}
		client, err = smtp.NewClient(tlsConn, cfg.SMTPHost)
		if err != nil {
			_ = tlsConn.Close()
			return fmt.Errorf("smtp client: %w", err)
		}
	} else {
		client, err = smtp.NewClient(rawConn, cfg.SMTPHost)
		if err != nil {
			_ = rawConn.Close()
			return fmt.Errorf("smtp client: %w", err)
		}
		if ok, _ := client.Extension("STARTTLS"); ok {
			if err := client.StartTLS(tlsCfg); err != nil {
				_ = client.Close()
				return fmt.Errorf("smtp starttls: %w", err)
			}
		}
	}
	defer client.Close()

	if cfg.SMTPUser != "" && cfg.SMTPPass != "" {
		auth := smtp.PlainAuth("", cfg.SMTPUser, cfg.SMTPPass, cfg.SMTPHost)
		if err := client.Auth(auth); err != nil {
			return fmt.Errorf("smtp auth: %w", err)
		}
	}

	if err := client.Mail(envelopeFrom); err != nil {
		return fmt.Errorf("smtp mail from: %w", err)
	}
	if err := client.Rcpt(toParsed.Address); err != nil {
		return fmt.Errorf("smtp rcpt to: %w", err)
	}
	wc, err := client.Data()
	if err != nil {
		return fmt.Errorf("smtp data: %w", err)
	}
	if _, err := wc.Write([]byte(msg)); err != nil {
		_ = wc.Close()
		return fmt.Errorf("smtp write: %w", err)
	}
	if err := wc.Close(); err != nil {
		return fmt.Errorf("smtp close data: %w", err)
	}
	if err := client.Quit(); err != nil {
		return fmt.Errorf("smtp quit: %w", err)
	}
	return nil
}

// SendOTPEmail delivers the 6-digit login code over SMTP (STARTTLS or implicit TLS on port 465).
func SendOTPEmail(ctx context.Context, cfg config.Config, toEmail, code string) error {
	msg, err := buildOTPMessage(cfg.SMTPFrom, toEmail, code)
	if err != nil {
		return err
	}
	return deliverSMTPMessage(ctx, cfg, toEmail, msg)
}

// SendAdminNotificationEmail delivers a health/missing-episode alert to the master admin when SMTP is configured.
func SendAdminNotificationEmail(ctx context.Context, cfg config.Config, toEmail, subject, bodyText string) error {
	msg, err := buildPlainEmailMessage(cfg.SMTPFrom, toEmail, subject, bodyText)
	if err != nil {
		return err
	}
	return deliverSMTPMessage(ctx, cfg, toEmail, msg)
}

func buildMultipartEmailMessage(fromHeader, toEmail, subject, textBody, htmlBody string) (string, error) {
	if strings.ContainsAny(fromHeader, "\r\n") || strings.ContainsAny(toEmail, "\r\n") || strings.ContainsAny(subject, "\r\n") {
		return "", fmt.Errorf("invalid header character")
	}
	fromAddr, err := mail.ParseAddress(strings.TrimSpace(fromHeader))
	if err != nil || fromAddr.Address == "" {
		return "", fmt.Errorf("invalid sender address")
	}
	toAddr, err := mail.ParseAddress(strings.TrimSpace(toEmail))
	if err != nil || toAddr.Address == "" {
		return "", fmt.Errorf("invalid recipient address")
	}
	if strings.TrimSpace(htmlBody) == "" {
		return buildPlainEmailMessage(fromHeader, toEmail, subject, textBody)
	}

	boundary := "streamos-" + RandomTokenHex(12)
	var b strings.Builder
	b.WriteString("From: " + strings.TrimSpace(fromHeader) + "\r\n")
	b.WriteString("To: " + toAddr.Address + "\r\n")
	b.WriteString("Subject: " + strings.TrimSpace(subject) + "\r\n")
	b.WriteString("Date: " + time.Now().UTC().Format(time.RFC1123Z) + "\r\n")
	b.WriteString("MIME-Version: 1.0\r\n")
	b.WriteString(fmt.Sprintf("Content-Type: multipart/alternative; boundary=%q\r\n", boundary))
	b.WriteString("\r\n")

	b.WriteString("--" + boundary + "\r\n")
	b.WriteString("Content-Type: text/plain; charset=UTF-8\r\n")
	b.WriteString("\r\n")
	b.WriteString(textBody)
	if !strings.HasSuffix(textBody, "\n") {
		b.WriteString("\r\n")
	}
	b.WriteString("\r\n")

	b.WriteString("--" + boundary + "\r\n")
	b.WriteString("Content-Type: text/html; charset=UTF-8\r\n")
	b.WriteString("\r\n")
	b.WriteString(htmlBody)
	if !strings.HasSuffix(htmlBody, "\n") {
		b.WriteString("\r\n")
	}
	b.WriteString("\r\n--" + boundary + "--\r\n")
	return b.String(), nil
}

// SendHTMLNotificationEmail delivers an email containing both plain-text and HTML parts over SMTP.
func SendHTMLNotificationEmail(ctx context.Context, cfg config.Config, toEmail, subject, textBody, htmlBody string) error {
	msg, err := buildMultipartEmailMessage(cfg.SMTPFrom, toEmail, subject, textBody, htmlBody)
	if err != nil {
		return err
	}
	return deliverSMTPMessage(ctx, cfg, toEmail, msg)
}

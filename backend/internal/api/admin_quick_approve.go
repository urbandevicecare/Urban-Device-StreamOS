package api

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"html"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"streamflix-api/internal/auth"
)

const adminQuickApproveTTL = 7 * 24 * time.Hour

func signAdminApprovalPayload(secret, payload string) []byte {
	mac := hmac.New(sha256.New, []byte(secret))
	_, _ = mac.Write([]byte("streamos:admin-quick-approve:v1:" + payload))
	return mac.Sum(nil)
}

// GenerateAdminApprovalToken creates an HMAC-SHA256 signed, expiring token allowing
// the master admin to approve or reject a pending user account directly from email.
func GenerateAdminApprovalToken(secret, userID, action string, exp time.Time) string {
	sec := strings.TrimSpace(secret)
	uid := strings.TrimSpace(userID)
	act := strings.ToLower(strings.TrimSpace(action))
	if sec == "" || uid == "" || (act != "approve" && act != "reject") {
		return ""
	}
	payload := fmt.Sprintf("%s|%s|%d", uid, act, exp.UTC().Unix())
	sig := signAdminApprovalPayload(sec, payload)
	return base64.RawURLEncoding.EncodeToString([]byte(payload)) + "." + hex.EncodeToString(sig)
}

// VerifyAdminApprovalToken validates the HMAC signature and expiration of an admin quick-approve token.
func VerifyAdminApprovalToken(secret, token string, now time.Time) (userID, action string, err error) {
	sec := strings.TrimSpace(secret)
	if sec == "" {
		return "", "", fmt.Errorf("missing signing secret")
	}
	parts := strings.Split(strings.TrimSpace(token), ".")
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		return "", "", fmt.Errorf("invalid approval link")
	}
	payloadBytes, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return "", "", fmt.Errorf("malformed approval link")
	}
	providedSig, err := hex.DecodeString(parts[1])
	if err != nil {
		return "", "", fmt.Errorf("malformed approval signature")
	}
	payload := string(payloadBytes)
	expectedSig := signAdminApprovalPayload(sec, payload)
	if !hmac.Equal(providedSig, expectedSig) {
		return "", "", fmt.Errorf("invalid approval signature")
	}

	fields := strings.Split(payload, "|")
	if len(fields) != 3 {
		return "", "", fmt.Errorf("invalid approval payload")
	}
	uid := strings.TrimSpace(fields[0])
	act := strings.ToLower(strings.TrimSpace(fields[1]))
	expUnix, pErr := strconv.ParseInt(strings.TrimSpace(fields[2]), 10, 64)
	if uid == "" || (act != "approve" && act != "reject") || pErr != nil {
		return "", "", fmt.Errorf("invalid approval fields")
	}
	if now.UTC().Unix() > expUnix {
		return "", "", fmt.Errorf("this approval link has expired")
	}
	return uid, act, nil
}

// BuildAdminQuickApproveURL returns an absolute StreamOS quick-approve URL backed by Hono -> Go /api/v1 proxy.
func BuildAdminQuickApproveURL(baseOrigin, token string) string {
	origin := strings.TrimRight(strings.TrimSpace(baseOrigin), "/")
	if origin == "" {
		origin = "https://streamos.urbandevicecare.co.uk"
	}
	return origin + "/api/v1/admin/users/quick-approve?token=" + url.QueryEscape(strings.TrimSpace(token))
}

func renderQuickApproveHTMLPage(w http.ResponseWriter, statusCode int, title, badgeText, badgeTone, bodyHTML string) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(statusCode)

	badgeBg := "rgba(56, 189, 248, 0.16)"
	badgeColor := "#7dd3fc"
	badgeBorder := "rgba(56, 189, 248, 0.36)"
	switch badgeTone {
	case "success":
		badgeBg = "rgba(28, 231, 131, 0.16)"
		badgeColor = "#6ee7b7"
		badgeBorder = "rgba(28, 231, 131, 0.42)"
	case "danger":
		badgeBg = "rgba(248, 113, 113, 0.16)"
		badgeColor = "#fca5a5"
		badgeBorder = "rgba(248, 113, 113, 0.42)"
	}

	page := fmt.Sprintf(`<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>%s — StreamOS</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
      background: radial-gradient(circle at top right, rgba(28, 231, 131, 0.12), transparent 55%%), #090a0d;
      color: #f4f5f7;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", "Segoe UI", sans-serif;
    }
    .card {
      width: 100%%;
      max-width: 480px;
      padding: 28px;
      border-radius: 18px;
      background: rgba(18, 20, 28, 0.92);
      border: 1px solid rgba(255, 255, 255, 0.12);
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.65);
    }
    .badge {
      display: inline-block;
      padding: 4px 10px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 0.08em;
      background: %s;
      color: %s;
      border: 1px solid %s;
      margin-bottom: 14px;
    }
    h1 {
      margin: 0 0 10px;
      font-size: 22px;
      line-height: 1.25;
    }
    p {
      margin: 0 0 16px;
      color: rgba(255, 255, 255, 0.76);
      font-size: 14px;
      line-height: 1.5;
    }
    .meta-box {
      padding: 14px 16px;
      border-radius: 12px;
      background: rgba(255, 255, 255, 0.04);
      border: 1px solid rgba(255, 255, 255, 0.09);
      margin-bottom: 20px;
      font-size: 13.5px;
      line-height: 1.65;
    }
    .meta-label { color: rgba(255, 255, 255, 0.52); display: inline-block; width: 78px; }
    .actions { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
    .btn-approve {
      padding: 11px 18px;
      border-radius: 999px;
      border: none;
      background: #1ce783;
      color: #06130c;
      font-size: 14px;
      font-weight: 700;
      cursor: pointer;
    }
    .btn-reject {
      padding: 11px 18px;
      border-radius: 999px;
      border: 1px solid rgba(248, 113, 113, 0.45);
      background: rgba(248, 113, 113, 0.14);
      color: #fca5a5;
      font-size: 14px;
      font-weight: 700;
      cursor: pointer;
    }
    .btn-ghost {
      display: inline-block;
      padding: 10px 16px;
      border-radius: 999px;
      border: 1px solid rgba(255, 255, 255, 0.18);
      background: rgba(255, 255, 255, 0.06);
      color: #f4f5f7;
      text-decoration: none;
      font-size: 13.5px;
      font-weight: 600;
      cursor: pointer;
    }
  </style>
</head>
<body>
  <main class="card">
    <span class="badge">%s</span>
    <h1>%s</h1>
    %s
  </main>
</body>
</html>`,
		html.EscapeString(title),
		badgeBg, badgeColor, badgeBorder,
		html.EscapeString(badgeText),
		html.EscapeString(title),
		bodyHTML,
	)
	_, _ = w.Write([]byte(page))
}

func (s *Server) HandleAdminQuickApprove(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodPost {
		_ = r.ParseForm()
		token := strings.TrimSpace(r.FormValue("token"))
		userID, action, err := VerifyAdminApprovalToken(s.Cfg.JWTSecret, token, time.Now().UTC())
		if err != nil {
			renderQuickApproveHTMLPage(
				w,
				http.StatusBadRequest,
				"Invalid or Expired Link",
				"APPROVAL LINK ERROR",
				"danger",
				fmt.Sprintf(`<p>%s</p><div class="actions"><a class="btn-ghost" href="/account">Open StreamOS Admin</a></div>`, html.EscapeString(err.Error())),
			)
			return
		}
		if s.Pool == nil {
			renderQuickApproveHTMLPage(w, http.StatusServiceUnavailable, "Service Unavailable", "ERROR", "danger", `<p>Database unavailable.</p>`)
			return
		}

		nextStatus := "approved"
		if action == "reject" {
			nextStatus = "rejected"
		}

		var email, displayName, curStatus string
		uErr := s.Pool.QueryRow(r.Context(), `
			UPDATE users
			SET status = $2, updated_at = NOW()
			WHERE id = $1::uuid
			RETURNING email, display_name, status
		`, userID, nextStatus).Scan(&email, &displayName, &curStatus)
		if uErr != nil {
			renderQuickApproveHTMLPage(
				w,
				http.StatusNotFound,
				"Account Not Found",
				"NOT FOUND",
				"danger",
				`<p>This StreamOS user account could not be found (it may have been deleted).</p><div class="actions"><a class="btn-ghost" href="/">Open StreamOS</a></div>`,
			)
			return
		}

		_, _ = s.Pool.Exec(r.Context(), `
			UPDATE admin_notifications
			SET is_read = TRUE
			WHERE kind = 'pending_user_approval' AND media_item_id = $1
		`, userID)

		if curStatus == "approved" && s.Cfg.SMTPEnabled() && strings.TrimSpace(email) != "" {
			cfgCopy := s.Cfg
			origin := requestPublicOrigin(r)
			targetEmail := strings.TrimSpace(email)
			targetName := strings.TrimSpace(displayName)
			go func() {
				sendCtx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
				defer cancel()
				greeting := "Hello"
				if targetName != "" {
					greeting = "Hi " + targetName
				}
				bodyText := fmt.Sprintf(
					"%s,\n\nYour StreamOS account (%s) has been approved! You can now sign in and start streaming:\n%s\n",
					greeting, targetEmail, origin,
				)
				if mErr := auth.SendAdminNotificationEmail(sendCtx, cfgCopy, targetEmail, "Your StreamOS Account Has Been Approved", bodyText); mErr != nil {
					log.Printf("[admin-quick-approve] welcome email failed for %s: %v", targetEmail, mErr)
				}
			}()
		}

		nameDisplay := strings.TrimSpace(displayName)
		if nameDisplay == "" {
			nameDisplay = email
		}
		if curStatus == "approved" {
			renderQuickApproveHTMLPage(
				w,
				http.StatusOK,
				"Account Approved",
				"APPROVED • NO SIGN-IN NEEDED",
				"success",
				fmt.Sprintf(
					`<p>Access is now active for <strong>%s</strong> (%s).</p><div class="actions"><a class="btn-ghost" href="/account">Open StreamOS</a></div>`,
					html.EscapeString(nameDisplay),
					html.EscapeString(email),
				),
			)
			return
		}

		renderQuickApproveHTMLPage(
			w,
			http.StatusOK,
			"Account Rejected",
			"REJECTED",
			"danger",
			fmt.Sprintf(
				`<p>Access request for <strong>%s</strong> (%s) has been rejected.</p><div class="actions"><a class="btn-ghost" href="/account">Open StreamOS</a></div>`,
				html.EscapeString(nameDisplay),
				html.EscapeString(email),
			),
		)
		return
	}

	token := strings.TrimSpace(r.URL.Query().Get("token"))
	userID, action, err := VerifyAdminApprovalToken(s.Cfg.JWTSecret, token, time.Now().UTC())
	if err != nil {
		renderQuickApproveHTMLPage(
			w,
			http.StatusBadRequest,
			"Invalid or Expired Link",
			"APPROVAL LINK ERROR",
			"danger",
			fmt.Sprintf(`<p>%s</p><div class="actions"><a class="btn-ghost" href="/account">Sign In to Approve</a></div>`, html.EscapeString(err.Error())),
		)
		return
	}
	if s.Pool == nil {
		renderQuickApproveHTMLPage(w, http.StatusServiceUnavailable, "Service Unavailable", "ERROR", "danger", `<p>Database unavailable.</p>`)
		return
	}

	var email, displayName, provider, curStatus string
	var createdAt time.Time
	qErr := s.Pool.QueryRow(r.Context(), `
		SELECT email, display_name, auth_provider, status, created_at
		FROM users
		WHERE id = $1::uuid
		LIMIT 1
	`, userID).Scan(&email, &displayName, &provider, &curStatus, &createdAt)
	if qErr != nil {
		renderQuickApproveHTMLPage(
			w,
			http.StatusNotFound,
			"Account Not Found",
			"NOT FOUND",
			"danger",
			`<p>This StreamOS user account no longer exists.</p><div class="actions"><a class="btn-ghost" href="/">Open StreamOS</a></div>`,
		)
		return
	}

	nameDisplay := strings.TrimSpace(displayName)
	if nameDisplay == "" {
		nameDisplay = "(no display name)"
	}
	provDisplay := strings.TrimSpace(provider)
	if provDisplay == "" {
		provDisplay = "email"
	}

	if curStatus != "pending" {
		tone := "success"
		title := "Account Already Approved"
		if curStatus == "rejected" {
			tone = "danger"
			title = "Account Already Rejected"
		}
		renderQuickApproveHTMLPage(
			w,
			http.StatusOK,
			title,
			strings.ToUpper(curStatus),
			tone,
			fmt.Sprintf(
				`<div class="meta-box"><div><span class="meta-label">Email:</span> <strong>%s</strong></div><div><span class="meta-label">Name:</span> %s</div><div><span class="meta-label">Provider:</span> %s</div><div><span class="meta-label">Status:</span> %s</div></div><div class="actions"><a class="btn-ghost" href="/account">Open StreamOS</a></div>`,
				html.EscapeString(email),
				html.EscapeString(nameDisplay),
				html.EscapeString(provDisplay),
				html.EscapeString(strings.ToUpper(curStatus)),
			),
		)
		return
	}

	altAction := "reject"
	altLabel := "Reject Account"
	altClass := "btn-reject"
	primaryLabel := "Approve Account Now"
	primaryClass := "btn-approve"
	primaryTitle := "Approve New StreamOS Account"
	if action == "reject" {
		altAction = "approve"
		altLabel = "Approve Instead"
		altClass = "btn-approve"
		primaryLabel = "Confirm Reject"
		primaryClass = "btn-reject"
		primaryTitle = "Reject StreamOS Account"
	}
	altToken := GenerateAdminApprovalToken(s.Cfg.JWTSecret, userID, altAction, time.Now().UTC().Add(adminQuickApproveTTL))

	bodyHTML := fmt.Sprintf(
		`<p>Confirm below without signing in to update this pending StreamOS signup:</p>
		<div class="meta-box">
		  <div><span class="meta-label">Email:</span> <strong>%s</strong></div>
		  <div><span class="meta-label">Name:</span> %s</div>
		  <div><span class="meta-label">Provider:</span> %s</div>
		  <div><span class="meta-label">Signed Up:</span> %s</div>
		</div>
		<div class="actions">
		  <form method="POST" action="/api/v1/admin/users/quick-approve">
		    <input type="hidden" name="token" value="%s" />
		    <button type="submit" class="%s">%s</button>
		  </form>
		  <form method="POST" action="/api/v1/admin/users/quick-approve">
		    <input type="hidden" name="token" value="%s" />
		    <button type="submit" class="%s">%s</button>
		  </form>
		</div>`,
		html.EscapeString(email),
		html.EscapeString(nameDisplay),
		html.EscapeString(provDisplay),
		html.EscapeString(createdAt.UTC().Format("Jan 02, 2006 15:04 UTC")),
		html.EscapeString(token),
		primaryClass,
		primaryLabel,
		html.EscapeString(altToken),
		altClass,
		altLabel,
	)

	renderQuickApproveHTMLPage(w, http.StatusOK, primaryTitle, "NO SIGN-IN REQUIRED", "info", bodyHTML)
}

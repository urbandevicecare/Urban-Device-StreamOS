package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/mail"
	"net/url"
	"strings"
	"time"

	"streamflix-api/internal/auth"
)

const inviteTTL = 7 * 24 * time.Hour

type UserInviteDTO struct {
	ID            string `json:"id"`
	InviterUserID string `json:"inviterUserId"`
	InviterEmail  string `json:"inviterEmail,omitempty"`
	InviterName   string `json:"inviterName,omitempty"`
	InvitedEmail  string `json:"invitedEmail"`
	Token         string `json:"token"`
	InviteURL     string `json:"inviteUrl"`
	Status        string `json:"status"`
	ExpiresAt     string `json:"expiresAt"`
	AcceptedAt    string `json:"acceptedAt,omitempty"`
	CreatedAt     string `json:"createdAt"`
}

// BuildInviteURL creates an email-tied invite link expiring after 7 days.
func BuildInviteURL(baseOrigin, token string) string {
	origin := strings.TrimRight(strings.TrimSpace(baseOrigin), "/")
	if origin == "" {
		origin = "https://streamos.urbandevicecare.co.uk"
	}
	return origin + "/account?invite=" + url.QueryEscape(strings.TrimSpace(token))
}

// ComputeInviteEffectiveStatus marks pending invites past expiresAt as "expired".
func ComputeInviteEffectiveStatus(storedStatus string, expiresAt, now time.Time) string {
	st := strings.ToLower(strings.TrimSpace(storedStatus))
	if st == "pending" && !now.Before(expiresAt) {
		return "expired"
	}
	return st
}

// ValidateInviteMatch enforces that the invite is pending, unexpired, and bound strictly to loginEmail.
func ValidateInviteMatch(invitedEmail, loginEmail, storedStatus string, expiresAt, now time.Time) error {
	st := ComputeInviteEffectiveStatus(storedStatus, expiresAt, now)
	switch st {
	case "accepted":
		return fmt.Errorf("this invite link has already been used")
	case "revoked":
		return fmt.Errorf("this invite link was revoked")
	case "expired":
		return fmt.Errorf("this invite link expired (invites are valid for 7 days)")
	case "pending":
	default:
		return fmt.Errorf("invalid invite status")
	}
	invNorm := strings.ToLower(strings.TrimSpace(invitedEmail))
	logNorm := strings.ToLower(strings.TrimSpace(loginEmail))
	if invNorm == "" || logNorm == "" || invNorm != logNorm {
		return fmt.Errorf("this invite is tied strictly to %s", invitedEmail)
	}
	return nil
}

func requestPublicOrigin(r *http.Request) string {
	if origin := strings.TrimSpace(r.Header.Get("Origin")); origin != "" && IsSafePublicIPTVURL(origin) {
		return strings.TrimRight(origin, "/")
	}
	return "https://streamos.urbandevicecare.co.uk"
}

func (s *Server) resolvePendingInviteForLogin(ctx context.Context, email, inviteToken string) (inviteID, inviterID string, err error) {
	normEmail := strings.ToLower(strings.TrimSpace(email))
	tok := strings.TrimSpace(inviteToken)
	now := time.Now().UTC()

	if tok != "" {
		var rowID, rowInviterID, invitedEmail, status string
		var expiresAt time.Time
		qErr := s.Pool.QueryRow(ctx, `
			SELECT id::text, inviter_user_id::text, invited_email, status, expires_at
			FROM user_invites
			WHERE token = $1
			LIMIT 1
		`, tok).Scan(&rowID, &rowInviterID, &invitedEmail, &status, &expiresAt)
		if qErr != nil {
			return "", "", fmt.Errorf("invite link not found")
		}
		if vErr := ValidateInviteMatch(invitedEmail, normEmail, status, expiresAt, now); vErr != nil {
			return "", "", vErr
		}
		return rowID, rowInviterID, nil
	}

	if normEmail == "" {
		return "", "", nil
	}
	var rowID, rowInviterID string
	qErr := s.Pool.QueryRow(ctx, `
		SELECT id::text, inviter_user_id::text
		FROM user_invites
		WHERE LOWER(invited_email) = LOWER($1)
		  AND status = 'pending'
		  AND expires_at > NOW()
		ORDER BY created_at DESC
		LIMIT 1
	`, normEmail).Scan(&rowID, &rowInviterID)
	if qErr != nil {
		return "", "", nil
	}
	return rowID, rowInviterID, nil
}

func (s *Server) markInviteAccepted(ctx context.Context, inviteID, acceptedUserID string) {
	if strings.TrimSpace(inviteID) == "" || strings.TrimSpace(acceptedUserID) == "" {
		return
	}
	_, _ = s.Pool.Exec(ctx, `
		UPDATE user_invites
		SET status = 'accepted',
		    accepted_user_id = $2::uuid,
		    accepted_at = NOW()
		WHERE id = $1::uuid AND status = 'pending'
	`, inviteID, acceptedUserID)
}

func (s *Server) HandleCreateInvite(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		auth.WriteJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "unauthorized"})
		return
	}
	var body struct {
		Email string `json:"email"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_json"})
		return
	}
	addr, err := mail.ParseAddress(strings.TrimSpace(body.Email))
	if err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_email"})
		return
	}
	targetEmail := strings.ToLower(strings.TrimSpace(addr.Address))
	if targetEmail == strings.ToLower(strings.TrimSpace(claims.Email)) {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "cannot_invite_yourself"})
		return
	}

	token := auth.RandomTokenHex(24)
	expiresAt := time.Now().UTC().Add(inviteTTL)

	// Revoke older unused pending invites from this inviter to the same email
	_, _ = s.Pool.Exec(r.Context(), `
		UPDATE user_invites
		SET status = 'revoked'
		WHERE inviter_user_id = $1::uuid AND LOWER(invited_email) = LOWER($2) AND status = 'pending'
	`, claims.UserID, targetEmail)

	var inv UserInviteDTO
	var exp, created time.Time
	err = s.Pool.QueryRow(r.Context(), `
		INSERT INTO user_invites (inviter_user_id, invited_email, token, status, expires_at)
		VALUES ($1::uuid, $2, $3, 'pending', $4)
		RETURNING id::text, inviter_user_id::text, invited_email, token, status, expires_at, created_at
	`, claims.UserID, targetEmail, token, expiresAt).Scan(
		&inv.ID, &inv.InviterUserID, &inv.InvitedEmail, &inv.Token, &inv.Status, &exp, &created,
	)
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	inv.InviterEmail = claims.Email
	inv.InviteURL = BuildInviteURL(requestPublicOrigin(r), inv.Token)
	inv.ExpiresAt = exp.UTC().Format(time.RFC3339)
	inv.CreatedAt = created.UTC().Format(time.RFC3339)

	if s.Cfg.SMTPEnabled() {
		cfgCopy := s.Cfg
		inviteLink := inv.InviteURL
		inviterEmail := claims.Email
		go func() {
			sendCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			msg := fmt.Sprintf(
				"You were personally invited to StreamOS by %s.\n\nUse your private invite link within 7 days (tied strictly to %s):\n%s\n\nPlease keep this link private and do not share it publicly or on social media.",
				inviterEmail, targetEmail, inviteLink,
			)
			_ = auth.SendAdminNotificationEmail(sendCtx, cfgCopy, targetEmail, "Your Private StreamOS Invite (Valid 7 Days)", msg)
		}()
	}

	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "invite": inv})
}

func (s *Server) HandleListInvites(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		auth.WriteJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "unauthorized"})
		return
	}
	showAll := strings.EqualFold(claims.Role, "admin") && r.URL.Query().Get("all") == "1"
	origin := requestPublicOrigin(r)

	query := `
		SELECT ui.id::text, ui.inviter_user_id::text, COALESCE(u.email, ''), COALESCE(u.display_name, ''),
		       ui.invited_email, ui.token, ui.status, ui.expires_at, ui.accepted_at, ui.created_at
		FROM user_invites ui
		LEFT JOIN users u ON u.id = ui.inviter_user_id
		WHERE ui.inviter_user_id = $1::uuid
		ORDER BY ui.created_at DESC
		LIMIT 50
	`
	args := []any{claims.UserID}
	if showAll {
		query = `
			SELECT ui.id::text, ui.inviter_user_id::text, COALESCE(u.email, ''), COALESCE(u.display_name, ''),
			       ui.invited_email, ui.token, ui.status, ui.expires_at, ui.accepted_at, ui.created_at
			FROM user_invites ui
			LEFT JOIN users u ON u.id = ui.inviter_user_id
			ORDER BY ui.created_at DESC
			LIMIT 100
		`
		args = nil
	}

	rows, err := s.Pool.Query(r.Context(), query, args...)
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	defer rows.Close()

	now := time.Now().UTC()
	invites := []UserInviteDTO{}
	for rows.Next() {
		var inv UserInviteDTO
		var storedStatus string
		var exp, created time.Time
		var acc *time.Time
		if rows.Scan(
			&inv.ID, &inv.InviterUserID, &inv.InviterEmail, &inv.InviterName,
			&inv.InvitedEmail, &inv.Token, &storedStatus, &exp, &acc, &created,
		) == nil {
			inv.Status = ComputeInviteEffectiveStatus(storedStatus, exp, now)
			inv.InviteURL = BuildInviteURL(origin, inv.Token)
			inv.ExpiresAt = exp.UTC().Format(time.RFC3339)
			inv.CreatedAt = created.UTC().Format(time.RFC3339)
			if acc != nil {
				inv.AcceptedAt = acc.UTC().Format(time.RFC3339)
			}
			invites = append(invites, inv)
		}
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "invites": invites})
}

func (s *Server) HandleDeleteInvite(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		auth.WriteJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "unauthorized"})
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "missing_id"})
		return
	}
	var err error
	if strings.EqualFold(claims.Role, "admin") {
		_, err = s.Pool.Exec(r.Context(), `DELETE FROM user_invites WHERE id = $1::uuid`, id)
	} else {
		_, err = s.Pool.Exec(r.Context(), `DELETE FROM user_invites WHERE id = $1::uuid AND inviter_user_id = $2::uuid`, id, claims.UserID)
	}
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) HandleValidateInvite(w http.ResponseWriter, r *http.Request) {
	tok := strings.TrimSpace(r.URL.Query().Get("token"))
	if tok == "" {
		auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "valid": false, "reason": "missing_token"})
		return
	}
	var invitedEmail, inviterName, inviterEmail, status string
	var expiresAt time.Time
	err := s.Pool.QueryRow(r.Context(), `
		SELECT ui.invited_email, COALESCE(u.display_name, ''), COALESCE(u.email, ''), ui.status, ui.expires_at
		FROM user_invites ui
		LEFT JOIN users u ON u.id = ui.inviter_user_id
		WHERE ui.token = $1
		LIMIT 1
	`, tok).Scan(&invitedEmail, &inviterName, &inviterEmail, &status, &expiresAt)
	if err != nil {
		auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "valid": false, "reason": "invalid"})
		return
	}
	eff := ComputeInviteEffectiveStatus(status, expiresAt, time.Now().UTC())
	if eff != "pending" {
		auth.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":           true,
			"valid":        false,
			"reason":       eff,
			"invitedEmail": invitedEmail,
		})
		return
	}
	if strings.TrimSpace(inviterName) == "" {
		inviterName = inviterEmail
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":           true,
		"valid":        true,
		"invitedEmail": invitedEmail,
		"inviterName":  inviterName,
		"expiresAt":    expiresAt.UTC().Format(time.RFC3339),
	})
}

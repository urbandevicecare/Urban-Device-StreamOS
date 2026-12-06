package auth

import (
	"context"
	"crypto/rand"
	"fmt"
	"log"
	"math/big"
	"strings"
	"time"

	"streamflix-api/internal/cache"
)

const otpTTL = 10 * time.Minute

func GenerateAndStoreOTP(ctx context.Context, store cache.Store, email string) (string, error) {
	norm := strings.ToLower(strings.TrimSpace(email))
	if norm == "" || !strings.Contains(norm, "@") {
		return "", fmt.Errorf("invalid email address")
	}
	n, err := rand.Int(rand.Reader, big.NewInt(900000))
	if err != nil {
		return "", err
	}
	code := fmt.Sprintf("%06d", 100000+n.Int64())
	store.Set(ctx, "otp:"+norm, code, otpTTL)
	log.Printf("[auth/otp] passwordless login code for %s: %s (valid 10m)", norm, code)
	return code, nil
}

func VerifyOTP(ctx context.Context, store cache.Store, email, code string) bool {
	norm := strings.ToLower(strings.TrimSpace(email))
	trimmed := strings.TrimSpace(code)
	if norm == "" || len(trimmed) != 6 {
		return false
	}
	expected, ok := store.Get(ctx, "otp:"+norm)
	if !ok || expected != trimmed {
		return false
	}
	store.Delete(ctx, "otp:"+norm)
	return true
}

package cache

import (
	"context"
	"testing"
	"time"
)

func TestMemoryStoreTTLAndPrefix(t *testing.T) {
	ctx := context.Background()
	store := NewStore(ctx, "")
	if store.BackendName() != "memory" {
		t.Fatalf("expected memory backend, got %s", store.BackendName())
	}

	store.Set(ctx, "catalog:all", "ok", 50*time.Millisecond)
	store.Set(ctx, "catalog:anime", "yes", 5*time.Second)
	if v, ok := store.Get(ctx, "catalog:all"); !ok || v != "ok" {
		t.Fatalf("expected cache hit, got %q %v", v, ok)
	}

	time.Sleep(70 * time.Millisecond)
	if _, ok := store.Get(ctx, "catalog:all"); ok {
		t.Fatal("expected catalog:all to expire")
	}

	store.DeletePrefix(ctx, "catalog:")
	if _, ok := store.Get(ctx, "catalog:anime"); ok {
		t.Fatal("expected catalog:anime to be deleted by prefix")
	}
}

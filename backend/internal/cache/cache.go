package cache

import (
	"context"
	"strings"
	"sync"
	"time"

	"github.com/redis/go-redis/v9"
)

// Store provides a unified caching abstraction backed by Redis or an in-memory TTL store.
type Store interface {
	Get(ctx context.Context, key string) (string, bool)
	Set(ctx context.Context, key string, val string, ttl time.Duration)
	Delete(ctx context.Context, key string)
	DeletePrefix(ctx context.Context, prefix string)
	BackendName() string
}

type memEntry struct {
	val       string
	expiresAt time.Time
}

type MemoryStore struct {
	mu    sync.RWMutex
	items map[string]memEntry
}

func NewMemoryStore() *MemoryStore {
	return &MemoryStore{items: make(map[string]memEntry)}
}

func (m *MemoryStore) Get(_ context.Context, key string) (string, bool) {
	m.mu.RLock()
	entry, ok := m.items[key]
	m.mu.RUnlock()
	if !ok {
		return "", false
	}
	if time.Now().After(entry.expiresAt) {
		m.mu.Lock()
		delete(m.items, key)
		m.mu.Unlock()
		return "", false
	}
	return entry.val, true
}

func (m *MemoryStore) Set(_ context.Context, key string, val string, ttl time.Duration) {
	if ttl <= 0 {
		ttl = 5 * time.Minute
	}
	m.mu.Lock()
	m.items[key] = memEntry{val: val, expiresAt: time.Now().Add(ttl)}
	m.mu.Unlock()
}

func (m *MemoryStore) Delete(_ context.Context, key string) {
	m.mu.Lock()
	delete(m.items, key)
	m.mu.Unlock()
}

func (m *MemoryStore) DeletePrefix(_ context.Context, prefix string) {
	m.mu.Lock()
	for k := range m.items {
		if strings.HasPrefix(k, prefix) {
			delete(m.items, k)
		}
	}
	m.mu.Unlock()
}

func (m *MemoryStore) BackendName() string {
	return "memory"
}

type RedisStore struct {
	client   *redis.Client
	fallback *MemoryStore
}

// NewStore connects to Redis if redisURL is provided and reachable, otherwise falls back to memory.
func NewStore(ctx context.Context, redisURL string) Store {
	mem := NewMemoryStore()
	if strings.TrimSpace(redisURL) == "" {
		return mem
	}
	opts, err := redis.ParseURL(redisURL)
	if err != nil {
		return mem
	}
	client := redis.NewClient(opts)
	pingCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	if err := client.Ping(pingCtx).Err(); err != nil {
		_ = client.Close()
		return mem
	}
	return &RedisStore{client: client, fallback: mem}
}

func (r *RedisStore) Get(ctx context.Context, key string) (string, bool) {
	val, err := r.client.Get(ctx, key).Result()
	if err == nil {
		return val, true
	}
	return r.fallback.Get(ctx, key)
}

func (r *RedisStore) Set(ctx context.Context, key string, val string, ttl time.Duration) {
	if ttl <= 0 {
		ttl = 5 * time.Minute
	}
	_ = r.client.Set(ctx, key, val, ttl).Err()
	r.fallback.Set(ctx, key, val, ttl)
}

func (r *RedisStore) Delete(ctx context.Context, key string) {
	_ = r.client.Del(ctx, key).Err()
	r.fallback.Delete(ctx, key)
}

func (r *RedisStore) DeletePrefix(ctx context.Context, prefix string) {
	r.fallback.DeletePrefix(ctx, prefix)
	iter := r.client.Scan(ctx, 0, prefix+"*", 100).Iterator()
	var keys []string
	for iter.Next(ctx) {
		keys = append(keys, iter.Val())
	}
	if len(keys) > 0 {
		_ = r.client.Del(ctx, keys...).Err()
	}
}

func (r *RedisStore) BackendName() string {
	return "redis"
}

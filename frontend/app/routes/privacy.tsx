import { createRoute } from 'honox/factory'

export default createRoute((c) => {
  return c.render(
    <>
      <header class="topbar desktop-only-topbar">
        <nav class="nav-group" aria-label="Primary navigation">
          <div class="nav-pills" role="navigation">
            <a href="/" class="nav-pill">
              Home
            </a>
            <a href="/live-tv" class="nav-pill">
              Live TV
            </a>
            <a href="/sports" class="nav-pill">
              Sports
            </a>
            <a href="/anime" class="nav-pill">
              Anime
            </a>
            <a href="/series" class="nav-pill">
              Series
            </a>
            <a href="/movies" class="nav-pill">
              Movies
            </a>
          </div>
        </nav>
        <div class="status-right">
          <a href="/account" class="nav-pill account-nav-pill">
            Account
          </a>
        </div>
      </header>
      <main
        class="privacy-page-main"
        style={{
          maxWidth: '780px',
          margin: '0 auto',
          padding: '48px 24px 80px',
          color: '#e5e7eb',
          lineHeight: 1.7,
          fontFamily: 'system-ui, -apple-system, sans-serif',
        }}
      >
      <p style={{ marginBottom: '24px' }}>
        <a href="/" style={{ color: '#60a5fa', textDecoration: 'none', fontWeight: 500 }}>
          ← Back to Urban Device StreamOS
        </a>
      </p>

      <h1 style={{ fontSize: '2rem', fontWeight: 700, color: '#ffffff', marginBottom: '8px' }}>
        Privacy Policy &amp; Legal Notice
      </h1>
      <p style={{ color: '#9ca3af', fontSize: '0.95rem', marginBottom: '32px' }}>
        Urban Device StreamOS (https://streamos.urbandevicecare.co.uk) — Last updated: December 6, 2026
      </p>

      <section style={{ marginBottom: '28px' }}>
        <h2 style={{ fontSize: '1.25rem', fontWeight: 600, color: '#ffffff', marginBottom: '8px' }}>
          1. Who We Are
        </h2>
        <p>
          Urban Device StreamOS is operated by Urban Device Care. For privacy or data requests, contact{' '}
          <a href="mailto:streamos@urbandevicecare.co.uk" style={{ color: '#60a5fa' }}>
            streamos@urbandevicecare.co.uk
          </a>
          .
        </p>
      </section>

      <section style={{ marginBottom: '28px' }}>
        <h2 style={{ fontSize: '1.25rem', fontWeight: 600, color: '#ffffff', marginBottom: '8px' }}>
          2. Information We Collect
        </h2>
        <ul style={{ paddingLeft: '20px' }}>
          <li>
            <strong>Account information:</strong> Your email address and optional display name used for passwordless
            one-time passcode (OTP) sign-in.
          </li>
          <li>
            <strong>Playback &amp; library activity:</strong> Watch progress, episode completion, watchlist/favorites,
            and ratings saved to your account.
          </li>
          <li>
            <strong>Optional Trakt connection:</strong> If you choose to connect Trakt via OAuth, we store your Trakt
            username and OAuth access/refresh tokens to sync your watchlist, playback progress, and custom lists.
          </li>
        </ul>
      </section>

      <section style={{ marginBottom: '28px' }}>
        <h2 style={{ fontSize: '1.25rem', fontWeight: 600, color: '#ffffff', marginBottom: '8px' }}>
          3. How We Use Information
        </h2>
        <p>
          We use your data solely to authenticate your session, synchronize playback continuity, maintain your personal
          lists and recommendations, and (when enabled) sync with Trakt. We do not sell, rent, or share personal data
          with third-party advertisers.
        </p>
      </section>

      <section style={{ marginBottom: '28px' }}>
        <h2 style={{ fontSize: '1.25rem', fontWeight: 600, color: '#ffffff', marginBottom: '8px' }}>
          4. Cookies &amp; Session Storage
        </h2>
        <p>
          Urban Device StreamOS sets an HTTP-only session cookie strictly required to keep you signed in across
          requests. No third-party advertising or cross-site tracking cookies are used.
        </p>
      </section>

      <section style={{ marginBottom: '28px' }}>
        <h2 style={{ fontSize: '1.25rem', fontWeight: 600, color: '#ffffff', marginBottom: '8px' }}>
          5. Third-Party Services &amp; Data Deletion
        </h2>
        <p>
          Metadata, artwork, and optional sync integrations are provided via Trakt and TMDB. You can disconnect your
          Trakt account at any time from your Account settings, or email{' '}
          <a href="mailto:streamos@urbandevicecare.co.uk" style={{ color: '#60a5fa' }}>
            streamos@urbandevicecare.co.uk
          </a>{' '}
          to request deletion of your account and associated records.
        </p>
      </section>

      <section
        style={{
          marginTop: '36px',
          padding: '20px',
          borderRadius: '10px',
          background: 'rgba(255, 255, 255, 0.05)',
          border: '1px solid rgba(255, 255, 255, 0.12)',
        }}
      >
        <h2 style={{ fontSize: '1.15rem', fontWeight: 600, color: '#ffffff', marginBottom: '10px' }}>
          Third-Party Attribution &amp; Trakt Notice
        </h2>
        <p style={{ marginBottom: '8px' }}>
          Urban Device StreamOS uses Trakt but is not endorsed or certified by Trakt.
        </p>
        <p style={{ margin: 0, color: '#d1d5db' }}>
          This product uses the TMDB API but is not endorsed or certified by TMDB.
        </p>
      </section>
      </main>
    </>,
    {
      title: 'Privacy Policy & Legal Notice — Urban Device StreamOS',
    },
  )
})

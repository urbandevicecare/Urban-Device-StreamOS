import { createClient } from 'honox/client'
import { installTvSpatialNav } from './data/tvSpatialNav'

const bootStreamOSClient = () => {
  void createClient()
  installTvSpatialNav()
}

if (typeof document !== 'undefined' && document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootStreamOSClient, { once: true })
} else {
  bootStreamOSClient()
}

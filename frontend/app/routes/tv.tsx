import { createRoute } from 'honox/factory'
import type { BrowseNavTab } from '../data/browseProps'
import TvBrowseShell from '../islands/TvBrowseShell'

const VALID_TABS = new Set<BrowseNavTab>([
  'all',
  'channels',
  'sports',
  'movies',
  'series',
  'anime',
  'mylist',
  'account',
])

export default createRoute((c) => {
  const rawTab = (c.req.query('tab') ?? 'all').trim().toLowerCase() as BrowseNavTab
  const initialNav: BrowseNavTab = VALID_TABS.has(rawTab) ? rawTab : 'all'
  return c.render(<TvBrowseShell initialNav={initialNav} />, {
    title: 'StreamOS TV',
  })
})

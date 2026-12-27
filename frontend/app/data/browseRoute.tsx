import type { Context } from 'hono'
import { loadBrowseProps, shouldServeDedicatedTvShell, type BrowseNavTab } from './browseProps'
import BrowseApp from '../islands/BrowseApp'
import TvBrowseShell from '../islands/TvBrowseShell'

export async function renderBrowseOrTvRoute(c: Context, nav: BrowseNavTab, title: string) {
  if (shouldServeDedicatedTvShell(c.req.header('user-agent'), c.req.query('tv'), c.req.header('cookie'))) {
    return c.render(<TvBrowseShell initialNav={nav} />, { title })
  }
  const props = await loadBrowseProps(c, nav)
  if (nav === 'mylist' && !props.initialUser) {
    return c.redirect('/account?next=%2Fmy-list', 302)
  }
  return c.render(<BrowseApp {...props} initialNav={nav} />, { title })
}

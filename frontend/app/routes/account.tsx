import { createRoute } from 'honox/factory'
import { loadBrowseProps } from '../data/browseProps'
import BrowseApp from '../islands/BrowseApp'

export default createRoute(async (c) => {
  const props = await loadBrowseProps(c, 'account')
  return c.render(<BrowseApp {...props} initialNav="account" />, {
    title: 'Account & Settings — StreamOS',
  })
})

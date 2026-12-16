import { createRoute } from 'honox/factory'
import { loadBrowseProps } from '../data/browseProps'
import BrowseApp from '../islands/BrowseApp'

export default createRoute(async (c) => {
  const props = await loadBrowseProps(c, 'series')
  return c.render(<BrowseApp {...props} initialNav="series" />, {
    title: 'Series — StreamOS',
  })
})

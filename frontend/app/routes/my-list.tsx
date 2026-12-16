import { createRoute } from 'honox/factory'
import { loadBrowseProps } from '../data/browseProps'
import BrowseApp from '../islands/BrowseApp'

export default createRoute(async (c) => {
  const props = await loadBrowseProps(c, 'mylist')
  if (!props.initialUser) {
    return c.redirect('/account?next=%2Fmy-list', 302)
  }
  return c.render(<BrowseApp {...props} initialNav="mylist" />, {
    title: 'My List — StreamOS',
  })
})

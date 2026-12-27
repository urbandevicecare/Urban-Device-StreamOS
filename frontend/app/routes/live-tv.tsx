import { createRoute } from 'honox/factory'
import { renderBrowseOrTvRoute } from '../data/browseRoute'

export default createRoute((c) => renderBrowseOrTvRoute(c, 'channels', 'Live TV & Guide — StreamOS'))

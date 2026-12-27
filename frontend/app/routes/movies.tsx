import { createRoute } from 'honox/factory'
import { renderBrowseOrTvRoute } from '../data/browseRoute'

export default createRoute((c) => renderBrowseOrTvRoute(c, 'movies', 'Movies — StreamOS'))

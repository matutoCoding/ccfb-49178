import type { RouteId, SurveyStore } from './store';

export interface PageContext {
  store: SurveyStore;
  navigate: (route: RouteId) => void;
}

export interface PageModule {
  mount(root: HTMLElement, ctx: PageContext): () => void;
}

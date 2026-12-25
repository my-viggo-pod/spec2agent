export interface Item {
  id: string;
  name: string;
  createdAt: string;
}

export interface CreateItemInput {
  name: string;
}

export interface ItemListResponse {
  items: Item[];
  total: number;
}

interface RouteRegistrar {
  get(path: string, handler: (...args: never[]) => unknown): void;
  post(path: string, handler: (...args: never[]) => unknown): void;
}

const ITEMS: Item[] = [
  { id: "item-1", name: "Sample Widget", createdAt: "2026-01-01T00:00:00Z" },
];

/**
 * List items with an optional limit.
 */
export function listItems(limit = 20): ItemListResponse {
  const sliced = ITEMS.slice(0, Math.max(1, Math.min(limit, 100)));
  return { items: sliced, total: ITEMS.length };
}

/**
 * Create a new item.
 */
export function createItem(input: CreateItemInput): Item {
  const created: Item = {
    id: `item-${ITEMS.length + 1}`,
    name: input.name,
    createdAt: new Date().toISOString(),
  };
  ITEMS.push(created);
  return created;
}

/**
 * Get a single item by its identifier.
 */
export function getItem(id: string): Item | undefined {
  return ITEMS.find((item) => item.id === id);
}

export function registerRoutes(router: RouteRegistrar): void {
  router.get("/items", listItems);
  router.post("/items", createItem);
  router.get("/items/{id}", getItem);
}

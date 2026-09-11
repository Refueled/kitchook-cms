export type RecipeStatus = 'active' | 'draft' | 'archived';
export type RecipeDifficulty = 'easy' | 'medium' | 'hard';

export interface RecipeSource {
  name: string | null;
  url: string | null;
}

/** Mirrors the server's JSON-friendly frontmatter view. */
export interface FrontmatterView {
  title: string;
  description: string | null;
  aliases: string[];
  tags: string[];
  categories: string[];
  cuisine: string[];
  meal: string[];
  prep_minutes: number | null;
  cook_minutes: number | null;
  total_minutes: number | null;
  servings: number | string | null;
  difficulty: RecipeDifficulty | null;
  favorite: boolean;
  image: string | null;
  source: RecipeSource | null;
  created: string | null;
  updated: string | null;
  status: RecipeStatus;
}

export interface RecipeSummary {
  slug: string;
  validSlug: boolean;
  hasDocument: boolean;
  images: string[];
  frontmatter: FrontmatterView | null;
  frontmatterError: string | null;
}

export interface RecipeProblem {
  path: string;
  reason: string;
}

export interface TrashEntry {
  /** Directory name in the trash, which identifies it for removal. */
  name: string;
  slug: string;
  deletedAt: string | null;
}

export interface RecipeList {
  recipes: RecipeSummary[];
  problems: RecipeProblem[];
}

export interface BodyGroup {
  name: string | null;
  items: string[];
}

export type BodySectionContent =
  | { kind: 'ingredients'; groups: BodyGroup[] }
  | { kind: 'instructions'; groups: BodyGroup[] }
  | { kind: 'list'; items: string[] }
  | { kind: 'raw'; markdown: string };

export interface BodySection {
  index: number;
  heading: string;
  content: BodySectionContent;
  /** Original text, preserved unless this section is edited. */
  raw: string;
  /** False when the section is exposed as raw Markdown because it did not parse cleanly. */
  structured: boolean;
}

export interface RecipeDetail {
  slug: string;
  text: string;
  body: string;
  frontmatter: FrontmatterView | null;
  frontmatterError: string | null;
  sections: BodySection[];
  images: string[];
}

export interface CookbookInfo {
  ok: boolean;
  contentDir: string;
  title: string;
}

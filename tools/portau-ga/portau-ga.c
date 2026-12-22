/*
 * Portau genetic algorithm (issue #315): a ONE-TIME offline run. Its result is hardcoded in
 * src/web/portau-solver.js; nothing runs this again automatically (not the website, not CI).
 *
 * A C port of the rules (src/web/portau-game.js) and the solver (src/web/portau-solver.js: the
 * expectiminimax search, its leaf heuristic, the warframe.com House bot and the greedy player),
 * fast enough to play the hundreds of thousands of matches a GA needs. The JS solver stops on a
 * time budget; this port stops on a node budget instead, so a run is deterministic. JS manages
 * about 650k nodes a second, so 200 ms a move is about 130k nodes.
 *
 * Two candidates are evolved, both judged by the win rate against the current solver:
 *   weights  the six leaf weights (HEURISTIC) of the existing search
 *   rule     a fixed playing rule without any search (five weights, see rule_action)
 *
 * Build and usage: see README.md next to this file.
 */
#include <math.h>
#include <setjmp.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#ifdef _OPENMP
#include <omp.h>
#endif

enum { SLOTS = 13, JOKER = 13, DEAD = 14, KINDS = 15, FULL = (1 << SLOTS) - 1, HAND = 8 };
enum { TRADES_PER_MATCH = 4, TRADES_PER_TURN = 4, STEAL_POINTS = 0 };
enum { PLACE, STEAL, TRADE, TRADE_ALL, PASS };

typedef struct { uint8_t type, kind, slot; } Action;
typedef struct { double now, threat, joker, trade, base, spread; } Weights;
/* The hand-set weights from #309, the baseline the GA ran against ("base"); the winner is in portau-solver.js. */
static const Weights HEURISTIC = { 0.6, 0.3, 1.5, 0.5, 1, 1.3 };

/* ------------------------------------------------------------------------------- random numbers */

/* splitmix64: seeds every match from (generation, deal) so all candidates meet the same deals. */
static uint64_t mix(uint64_t x) {
  x += 0x9e3779b97f4a7c15ULL;
  x = (x ^ (x >> 30)) * 0xbf58476d1ce4e5b9ULL;
  x = (x ^ (x >> 27)) * 0x94d049bb133111ebULL;
  return x ^ (x >> 31);
}
static double uniform(uint64_t *state) {
  *state = mix(*state);
  return (double)(*state >> 11) / 9007199254740992.0;
}

/* ------------------------------------------------------------------------------- rules */

static int slot_points(int filled, int slot) {
  int left = slot - 1, right = slot + 1;
  while (left >= 0 && !((filled >> left) & 1)) left--;
  while (right < SLOTS && !((filled >> right) & 1)) right++;
  if (left < 0 || right >= SLOTS) return 2;
  return slot - left == right - slot ? 7 : 4;
}

/* The search state of portau-game.js internal(): dead ranks merged into DEAD, hands sorted. */
typedef struct {
  int filled, jokers;
  int8_t deck[KINDS];
  int size, bottom;
  int8_t hand[2][HAND], n[2];
  int score[2], trades[2];
  int turn, passes, traded;
  int8_t fresh[HAND], nf;
} S;

static void insert_sorted(int8_t *hand, int8_t *n, int kind) {
  int i = *n;
  while (i > 0 && hand[i - 1] > kind) { hand[i] = hand[i - 1]; i--; }
  hand[i] = (int8_t)kind;
  (*n)++;
}
static void remove_one(int8_t *hand, int8_t *n, int kind) {
  int i = 0;
  while (hand[i] != kind) i++;
  memmove(hand + i, hand + i + 1, (size_t)(*n - i - 1));
  (*n)--;
}
static int count_of(const int8_t *hand, int n, int kind) {
  int c = 0;
  for (int i = 0; i < n; i++) c += hand[i] == kind;
  return c;
}
static int has(const int8_t *hand, int n, int kind) { return count_of(hand, n, kind) > 0; }

/* turnActions(): plays (place, steal), then trades; Trade All or a pass only when nothing fits. */
static int turn_actions(const S *s, Action *out) {
  int kinds[HAND], nk = 0, n = 0;
  const int8_t *hand = s->hand[s->turn];
  for (int i = 0; i < s->n[s->turn]; i++) if (!nk || kinds[nk - 1] != hand[i]) kinds[nk++] = hand[i];
  for (int k = 0; k < nk; k++) {
    int kind = kinds[k];
    if (kind == JOKER) {
      for (int slot = 0; slot < SLOTS; slot++) if (!((s->filled >> slot) & 1)) out[n++] = (Action){ PLACE, JOKER, (uint8_t)slot };
    } else if (kind < SLOTS) {
      if (!((s->filled >> kind) & 1)) out[n++] = (Action){ PLACE, (uint8_t)kind, (uint8_t)kind };
      else if ((s->jokers >> kind) & 1) out[n++] = (Action){ STEAL, 0, (uint8_t)kind };
    }
  }
  int plays = n;
  int can = s->score[s->turn] >= 1 && s->trades[s->turn] >= 1 && s->traded < TRADES_PER_TURN && s->size > 0;
  if (can) {
    for (int k = 0; k < nk; k++) {
      if (count_of(hand, s->n[s->turn], kinds[k]) > count_of(s->fresh, s->nf, kinds[k])) out[n++] = (Action){ TRADE, (uint8_t)kinds[k], 0 };
    }
  }
  if (!plays) out[n++] = (Action){ (uint8_t)(s->size > 0 ? TRADE_ALL : PASS), 0, 0 };
  return n;
}

static int immediate_points(const S *s, Action a) {
  if (a.type == PLACE) return slot_points(s->filled, a.slot);
  if (a.type == STEAL) return STEAL_POINTS;
  if (a.type == TRADE) return -1;
  return 0;
}

/* ------------------------------------------------------------------------------- state steps */

static void kill_rank(S *s, int slot) {
  s->deck[DEAD] += s->deck[slot];
  s->deck[slot] = 0;
  for (int p = 0; p < 2; p++) {
    while (has(s->hand[p], s->n[p], slot)) { remove_one(s->hand[p], &s->n[p], slot); insert_sorted(s->hand[p], &s->n[p], DEAD); }
  }
  while (has(s->fresh, s->nf, slot)) { remove_one(s->fresh, &s->nf, slot); insert_sorted(s->fresh, &s->nf, DEAD); }
}
static void with_draw(S *s, int p, int kind) {
  int from_bottom = s->size - s->bottom <= 0;
  s->deck[kind]--;
  insert_sorted(s->hand[p], &s->n[p], kind);
  s->size--;
  if (from_bottom) s->bottom--;
}
static void next_turn(S *s) { s->turn = 1 - s->turn; s->traded = 0; s->nf = 0; }

static int draw_outcomes(const S *s, int *kinds, double *probs) {
  int drawable = s->size - s->bottom, n = 0;
  if (drawable <= 0) {
    if (s->bottom > 0) { kinds[0] = JOKER; probs[0] = 1; return 1; }
    return 0;
  }
  for (int kind = 0; kind < KINDS; kind++) {
    int left = s->deck[kind] - (kind == JOKER ? s->bottom : 0);
    if (left > 0) { kinds[n] = kind; probs[n++] = (double)left / drawable; }
  }
  return n;
}

/* ------------------------------------------------------------------------------- leaf heuristic */

static int best_now(const S *s, const int8_t *hand, int n) {
  int best = 0, joker = has(hand, n, JOKER);
  for (int slot = 0; slot < SLOTS; slot++) {
    if ((s->filled >> slot) & 1) continue;
    if (joker || has(hand, n, slot)) { int pts = slot_points(s->filled, slot); if (pts > best) best = pts; }
  }
  return best;
}
static double heuristic(const S *s, const Weights *w) {
  int empty = 0;
  for (int slot = 0; slot < SLOTS; slot++) if (!((s->filled >> slot) & 1)) empty++;
  int p = s->turn, o = 1 - p;
  int up = s->trades[p] < s->score[p] ? s->trades[p] : s->score[p];
  int uo = s->trades[o] < s->score[o] ? s->trades[o] : s->score[o];
  double edge = w->now * best_now(s, s->hand[p], s->n[p]) - w->threat * best_now(s, s->hand[o], s->n[o])
    + w->joker * (count_of(s->hand[p], s->n[p], JOKER) - count_of(s->hand[o], s->n[o], JOKER))
    + w->trade * (up - uo) / 4.0;
  double lead = s->score[0] - s->score[1] + (p == 0 ? edge : -edge);
  return 1 / (1 + exp(-lead / (w->base + w->spread * sqrt(empty))));
}
static double terminal_value(const S *s) {
  if (s->score[0] == s->score[1]) return 0.5;
  return s->score[0] > s->score[1] ? 1 : 0;
}

/* ------------------------------------------------------------------------------- the search */

/* The memo of one search, keyed like stateKey() in JS (a 64-bit hash of the same fields). */
enum { MEMO_BITS = 19, MEMO_SIZE = 1 << MEMO_BITS, PROBE = 8 };
typedef struct { uint64_t key; uint32_t stamp; int8_t depth; double value; } Entry;

typedef struct {
  const Weights *w;
  int trade_plies;
  long nodes, budget;
  int estimated;
  jmp_buf out_of_nodes;
  Entry *memo;
  uint32_t stamp;
} Search;

static uint64_t state_key(const S *s, int trades) {
  uint64_t h = 1469598103934665603ULL;
#define PUT(v) (h = mix(h ^ (uint64_t)(int64_t)(v)))
  PUT(s->filled); PUT(s->jokers);
  for (int p = 0; p < 2; p++) { PUT(100 + s->n[p]); for (int i = 0; i < s->n[p]; i++) PUT(s->hand[p][i]); }
  PUT(s->score[0] - s->score[1]);
  for (int p = 0; p < 2; p++) { PUT(s->trades[p] < s->score[p] ? s->trades[p] : s->score[p]); PUT(s->trades[p]); }
  for (int k = 0; k < KINDS; k++) PUT(s->deck[k]);
  PUT(s->bottom); PUT(s->turn); PUT(s->passes); PUT(s->traded);
  PUT(200 + s->nf); for (int i = 0; i < s->nf; i++) PUT(s->fresh[i]);
  PUT(trades);
#undef PUT
  return h;
}

static double turn_value(Search *x, const S *s, int depth, int ply);

static double act(Search *x, const S *s, Action a, int depth, int ply) {
  int p = s->turn;
  S t = *s;
  int kinds[KINDS];
  double probs[KINDS];
  if (a.type == PLACE) {
    remove_one(t.hand[p], &t.n[p], a.kind);
    t.score[p] += slot_points(s->filled, a.slot);
    t.passes = 0;
    t.filled |= 1 << a.slot;
    if (a.kind == JOKER) t.jokers |= 1 << a.slot; else kill_rank(&t, a.slot);
    if (t.filled == FULL) return terminal_value(&t);
    if (depth <= 1 || t.size == 0) { next_turn(&t); return turn_value(x, &t, depth - 1, ply + 1); }
    double value = 0;
    int n = draw_outcomes(&t, kinds, probs);
    for (int i = 0; i < n; i++) {
      S u = t;
      with_draw(&u, p, kinds[i]);
      next_turn(&u);
      value += probs[i] * turn_value(x, &u, depth - 1, ply + 1);
    }
    return value;
  }
  if (a.type == STEAL) {
    remove_one(t.hand[p], &t.n[p], a.slot);
    insert_sorted(t.hand[p], &t.n[p], JOKER);
    t.score[p] += STEAL_POINTS;
    t.passes = 0;
    t.jokers &= ~(1 << a.slot);
    kill_rank(&t, a.slot);
    next_turn(&t);
    return turn_value(x, &t, depth - 1, ply + 1);
  }
  if (a.type == TRADE) {
    remove_one(t.hand[p], &t.n[p], a.kind);
    t.score[p] -= 1;
    t.trades[p] -= 1;
    t.traded++;
    double value = 0;
    int n = draw_outcomes(&t, kinds, probs);
    for (int i = 0; i < n; i++) {
      S u = t;
      with_draw(&u, p, kinds[i]);
      insert_sorted(u.fresh, &u.nf, kinds[i]);
      value += probs[i] * turn_value(x, &u, depth, ply);
    }
    return value;
  }
  if (a.type == TRADE_ALL) {
    t.n[p] = 0;
    t.passes = 0;
    if (depth <= 1) { next_turn(&t); return turn_value(x, &t, 0, ply + 1); }
    /* expectHand: up to four draws in a row into the mover's hand. Iterative over a small stack. */
    int draws = t.size < 4 ? t.size : 4;
    double value = 0;
    struct { S s; double prob; int left; } stack[128];
    int top = 0;
    stack[top++] = (typeof(stack[0])){ t, 1.0, draws };
    while (top) {
      typeof(stack[0]) cur = stack[--top];
      if (!cur.left) { next_turn(&cur.s); value += cur.prob * turn_value(x, &cur.s, depth - 1, ply + 1); continue; }
      int n = draw_outcomes(&cur.s, kinds, probs);
      for (int i = n - 1; i >= 0; i--) {
        S u = cur.s;
        with_draw(&u, p, kinds[i]);
        stack[top++] = (typeof(stack[0])){ u, cur.prob * probs[i], cur.left - 1 };
      }
    }
    return value;
  }
  next_turn(&t);
  t.passes = s->passes + 1;
  return turn_value(x, &t, depth - 1, ply + 1);
}

static double turn_value(Search *x, const S *s, int depth, int ply) {
  if (s->filled == FULL || s->passes >= 2) return terminal_value(s);
  if (depth <= 0) { x->estimated = 1; return heuristic(s, x->w); }
  if (++x->nodes > x->budget) longjmp(x->out_of_nodes, 1);
  int trades = ply < x->trade_plies;
  uint64_t key = state_key(s, trades);
  Entry *slot = NULL;
  for (int i = 0; i < PROBE; i++) {
    Entry *e = &x->memo[(key + (uint64_t)i) & (MEMO_SIZE - 1)];
    if (e->stamp != x->stamp) { if (!slot) slot = e; break; }
    if (e->key == key) { if (e->depth >= depth) return e->value; slot = e; break; }
  }
  Action actions[40];
  int n = turn_actions(s, actions);
  int maximise = s->turn == 0;
  double best = maximise ? -1 : 2;
  for (int i = 0; i < n; i++) {
    if (actions[i].type == TRADE && !trades) continue;
    double value = act(x, s, actions[i], depth, ply);
    if (maximise ? value > best : value < best) best = value;
  }
  if (!slot) slot = &x->memo[key & (MEMO_SIZE - 1)];
  *slot = (Entry){ key, x->stamp, (int8_t)depth, best };
  return best;
}

typedef struct { Action a; double win; int points; } Ranked;

static int by_win(const void *pa, const void *pb) {
  const Ranked *a = pa, *b = pb;
  if (a->win != b->win) return a->win < b->win ? 1 : -1;
  return b->points - a->points;
}
/* qsort is not stable; ties keep the action order like JS's stable sort. */
static void stable_sort(Ranked *r, int n, int (*cmp)(const void *, const void *)) {
  for (int i = 1; i < n; i++) {
    Ranked v = r[i];
    int j = i - 1;
    while (j >= 0 && cmp(&r[j], &v) > 0) { r[j + 1] = r[j]; j--; }
    r[j + 1] = v;
  }
}
static int by_points(const void *pa, const void *pb) { return ((const Ranked *)pb)->points - ((const Ranked *)pa)->points; }

typedef struct { Entry *memo; uint32_t stamp; } Memo;

/* analyse(): iterative deepening until exact, maxDepth or the node budget; best first. */
static int analyse(const S *root, const Weights *w, long budget, int max_depth, Memo *memo, Ranked *out, int *depth_out, int *exact_out) {
  Action actions[40];
  int n = turn_actions(root, actions);
  for (int i = 0; i < n; i++) out[i] = (Ranked){ actions[i], NAN, immediate_points(root, actions[i]) };
  stable_sort(out, n, by_points);
  long used = 0;
  *depth_out = 0;
  *exact_out = 0;
  Ranked ranked[40];
  for (int depth = 1; depth <= max_depth; depth++) {
    Search x = { .w = w, .trade_plies = 2, .budget = budget - used, .memo = memo->memo, .stamp = ++memo->stamp };
    if (x.budget <= 0) break;
    if (setjmp(x.out_of_nodes)) break;
    for (int i = 0; i < n; i++) {
      double value = act(&x, root, actions[i], depth, 0);
      ranked[i] = (Ranked){ actions[i], root->turn == 0 ? value : 1 - value, immediate_points(root, actions[i]) };
    }
    stable_sort(ranked, n, by_win);
    memcpy(out, ranked, sizeof(Ranked) * (size_t)n);
    used += x.nodes;
    *depth_out = depth;
    *exact_out = !x.estimated;
    if (*exact_out) break;
  }
  return n;
}

/* ------------------------------------------------------------------------------- the real match */

typedef struct {
  int8_t deck[56]; int deck_n;           /* deck[deck_n - 1] is the top */
  int8_t board[SLOTS];                   /* -1 empty, the rank, or JOKER */
  int8_t hand[2][HAND], fresh[2][HAND], n[2];
  int score[2], trades[2], turn, traded, passes, bottom_jokers;
} Game;

static void new_game(Game *g, uint64_t seed, int first) {
  memset(g, 0, sizeof *g);
  for (int i = 0; i < 56; i++) g->deck[i] = (int8_t)(i % 14);
  uint64_t r = seed;
  for (int i = 55; i > 0; i--) {
    int j = (int)(uniform(&r) * (i + 1));
    int8_t tmp = g->deck[i]; g->deck[i] = g->deck[j]; g->deck[j] = tmp;
  }
  g->deck_n = 56;
  memset(g->board, -1, sizeof g->board);
  g->trades[0] = g->trades[1] = TRADES_PER_MATCH;
  g->turn = first;
  for (int i = 0; i < 4; i++) for (int k = 0; k < 2; k++) { int p = k ? 1 - first : first; g->hand[p][g->n[p]++] = g->deck[--g->deck_n]; }
  int card = g->deck[--g->deck_n];
  while (card == JOKER) {
    memmove(g->deck + 1, g->deck, (size_t)g->deck_n);
    g->deck[0] = JOKER;
    g->deck_n++;
    g->bottom_jokers++;
    card = g->deck[--g->deck_n];
  }
  g->board[card] = (int8_t)card;
}

static int game_filled(const Game *g) {
  int mask = 0;
  for (int slot = 0; slot < SLOTS; slot++) if (g->board[slot] >= 0) mask |= 1 << slot;
  return mask;
}
static int game_over(const Game *g) { return game_filled(g) == FULL || g->passes >= 2; }

/* toPosition() + internal(): the public view as a search state. Every unseen card is in the deck. */
static void to_state(const Game *g, S *s) {
  memset(s, 0, sizeof *s);
  s->filled = game_filled(g);
  for (int slot = 0; slot < SLOTS; slot++) if (g->board[slot] == JOKER) s->jokers |= 1 << slot;
  int filled = s->filled, jokers = s->jokers;
#define CANON(k) ((k) < SLOTS && ((filled >> (k)) & 1) && !((jokers >> (k)) & 1) ? DEAD : (k))
  int jokers_in_deck = 0;
  for (int i = 0; i < g->deck_n; i++) { s->deck[CANON(g->deck[i])]++; jokers_in_deck += g->deck[i] == JOKER; }
  s->size = g->deck_n;
  s->bottom = g->bottom_jokers < jokers_in_deck ? g->bottom_jokers : jokers_in_deck;
  for (int p = 0; p < 2; p++) for (int i = 0; i < g->n[p]; i++) insert_sorted(s->hand[p], &s->n[p], CANON(g->hand[p][i]));
  for (int i = 0; i < g->n[g->turn]; i++) if (g->fresh[g->turn][i]) insert_sorted(s->fresh, &s->nf, CANON(g->hand[g->turn][i]));
#undef CANON
  memcpy(s->score, g->score, sizeof s->score);
  memcpy(s->trades, g->trades, sizeof s->trades);
  s->turn = g->turn; s->passes = g->passes; s->traded = g->traded;
}

static int take_card(Game *g, int kind, int tradable) {
  int p = g->turn;
  for (int i = 0; i < g->n[p]; i++) {
    int k = g->hand[p][i];
    int dead = k < SLOTS && g->board[k] >= 0 && g->board[k] != JOKER;
    if ((kind == DEAD ? dead : k == kind) && !(tradable && g->fresh[p][i])) {
      memmove(g->hand[p] + i, g->hand[p] + i + 1, (size_t)(g->n[p] - i - 1));
      memmove(g->fresh[p] + i, g->fresh[p] + i + 1, (size_t)(g->n[p] - i - 1));
      g->n[p]--;
      return k;
    }
  }
  fprintf(stderr, "no card %d in hand\n", kind);
  abort();
}
static void draw_into(Game *g, int fresh) {
  if (!g->deck_n) return;
  int p = g->turn;
  g->hand[p][g->n[p]] = g->deck[--g->deck_n];
  g->fresh[p][g->n[p]++] = (int8_t)fresh;
  if (g->bottom_jokers > g->deck_n) g->bottom_jokers = g->deck_n;
}
static void end_turn(Game *g) {
  g->turn = 1 - g->turn;
  g->traded = 0;
  memset(g->fresh, 0, sizeof g->fresh);
}

static void apply_action(Game *g, Action a) {
  int p = g->turn;
  if (a.type == PLACE) {
    int card = take_card(g, a.kind, 0);
    g->score[p] += slot_points(game_filled(g), a.slot);
    g->board[a.slot] = (int8_t)card;
    g->passes = 0;
    if (game_filled(g) != FULL) draw_into(g, 0);
    end_turn(g);
  } else if (a.type == STEAL) {
    take_card(g, a.slot, 0);
    g->board[a.slot] = (int8_t)a.slot;
    g->hand[p][g->n[p]] = JOKER;
    g->fresh[p][g->n[p]++] = 0;
    g->score[p] += STEAL_POINTS;
    g->passes = 0;
    end_turn(g);
  } else if (a.type == TRADE) {
    take_card(g, a.kind, 1);
    g->score[p] -= 1;
    g->trades[p] -= 1;
    g->traded++;
    draw_into(g, 1);
  } else if (a.type == TRADE_ALL) {
    g->n[p] = 0;
    for (int i = 0; i < 4; i++) draw_into(g, 0);
    g->passes = 0;
    end_turn(g);
  } else {
    g->passes++;
    end_turn(g);
  }
}

/* ------------------------------------------------------------------------------- players */

typedef enum { SOLVER, WEB, GREEDY, RULE } Kind;
typedef struct { Kind kind; Weights w; double rule[5]; long budget; } Player;

/* webBotAction(): the warframe.com House bot. */
static Action web_action(const S *s, uint64_t *random) {
  Action actions[40];
  int n = turn_actions(s, actions);
  const Action *trade = NULL;
  if (s->traded == 0) {
    int best = 0;
    for (int i = 0; i < n; i++) {
      if (actions[i].type != TRADE) continue;
      int kind = actions[i].kind;
      int worth = kind == JOKER ? 10 : kind >= SLOTS ? 0 : ((s->filled >> kind) & 1) ? (((s->jokers >> kind) & 1) ? 1 : 0) : slot_points(s->filled, kind);
      if (!trade || worth < best) { trade = &actions[i]; best = worth; }
    }
  }
  const Action *first_play = NULL, *first_steal = NULL;
  for (int points = 7; points >= 4; points -= 3) {
    for (int i = 0; i < n; i++) if (actions[i].type == PLACE && slot_points(s->filled, actions[i].slot) == points) return actions[i];
  }
  for (int i = 0; i < n; i++) {
    if (actions[i].type == PLACE && !first_play) first_play = &actions[i];
    if (actions[i].type == STEAL && !first_steal) first_steal = &actions[i];
  }
  if (first_play) return trade && uniform(random) < 0.3 ? *trade : *first_play;
  if (first_steal) return trade && uniform(random) < 0.6 ? *trade : *first_steal;
  if (trade) return *trade;
  for (int i = 0; i < n; i++) if (actions[i].type == TRADE_ALL || actions[i].type == PASS) return actions[i];
  abort();
}

/* greedyAction(): the highest-scoring play, never trades. */
static Action greedy_action(const S *s) {
  Action actions[40];
  int n = turn_actions(s, actions), best = -1;
  for (int i = 0; i < n; i++) {
    if (actions[i].type == TRADE) continue;
    if (best < 0 || immediate_points(s, actions[i]) > immediate_points(s, actions[best])) best = i;
  }
  return actions[best];
}

/*
 * The fixed rule (no search, no chance): each play, Trade All or pass is scored on the board it
 * leaves, with both hands known:
 *   points  +  r0 * own best play next turn (hand without the card)  -  r1 * opponent's best play now
 *   -  r2 if it spends a Joker
 * and before that, a card that cannot be played (dead, or nothing fits) is traded while the best
 * play scores below r3 and the player is ahead by at least r4 points (a trade costs one).
 */
static double rule_score(const S *s, Action a, const double *r) {
  S t = *s;
  int p = s->turn, points = immediate_points(s, a);
  if (a.type == PLACE) {
    remove_one(t.hand[p], &t.n[p], a.kind);
    t.filled |= 1 << a.slot;
    if (a.kind == JOKER) t.jokers |= 1 << a.slot; else kill_rank(&t, a.slot);
  } else if (a.type == STEAL) {
    remove_one(t.hand[p], &t.n[p], a.slot);
    insert_sorted(t.hand[p], &t.n[p], JOKER);
    t.jokers &= ~(1 << a.slot);
    kill_rank(&t, a.slot);
  } else if (a.type == TRADE_ALL) {
    t.n[p] = 0;
  }
  return points + r[0] * best_now(&t, t.hand[p], t.n[p]) - r[1] * best_now(&t, t.hand[1 - p], t.n[1 - p])
    - r[2] * (a.type == PLACE && a.kind == JOKER);
}
static Action rule_action(const S *s, const double *r) {
  Action actions[40];
  int n = turn_actions(s, actions), best = -1;
  double best_score = 0;
  for (int i = 0; i < n; i++) {
    if (actions[i].type == TRADE) continue;
    double score = rule_score(s, actions[i], r);
    if (best < 0 || score > best_score) { best = i; best_score = score; }
  }
  int p = s->turn;
  if (best_score < r[3] && s->score[p] - s->score[1 - p] >= r[4]) {
    for (int i = 0; i < n; i++) {
      Action a = actions[i];
      int unplayable = a.kind == DEAD || (a.kind < SLOTS && ((s->filled >> a.kind) & 1) && !((s->jokers >> a.kind) & 1));
      if (a.type == TRADE && unplayable) return a;
    }
  }
  return actions[best];
}

static Action choose(const Player *pl, const Game *g, Memo *memo, uint64_t *random) {
  S s;
  to_state(g, &s);
  if (pl->kind == WEB) return web_action(&s, random);
  if (pl->kind == GREEDY) return greedy_action(&s);
  if (pl->kind == RULE) return rule_action(&s, pl->rule);
  Ranked ranked[40];
  int depth, exact;
  analyse(&s, &pl->w, pl->budget, 40, memo, ranked, &depth, &exact);
  return ranked[0].a;
}

/* One match; returns 1 if player a won, 0.5 for a tie, 0 if b won. a moves first when a_first. */
static double match(const Player *a, const Player *b, uint64_t seed, int a_first, Memo *memo) {
  Game g;
  new_game(&g, seed, 0);
  uint64_t random = mix(seed ^ 0x5eed);
  const Player *seat[2] = { a_first ? a : b, a_first ? b : a };
  while (!game_over(&g)) apply_action(&g, choose(seat[g.turn], &g, memo, &random));
  int sa = g.score[a_first ? 0 : 1], sb = g.score[a_first ? 1 : 0];
  return sa == sb ? 0.5 : sa > sb;
}

static Memo *memos;
static int threads = 1;

static Memo *my_memo(void) {
#ifdef _OPENMP
  return &memos[omp_get_thread_num()];
#else
  return &memos[0];
#endif
}

/* Mean result of a against b over `deals` deals, each played from both seats. */
static double versus(const Player *a, const Player *b, uint64_t base_seed, int deals) {
  double total = 0;
#pragma omp parallel for schedule(dynamic, 1) reduction(+ : total)
  for (int i = 0; i < 2 * deals; i++) total += match(a, b, mix(base_seed + (uint64_t)(i / 2)), i % 2, my_memo());
  return total / (2.0 * deals);
}

/* ------------------------------------------------------------------------------- the GA */

typedef struct { const char *name; double lo, hi; } Gene;
static const Gene WEIGHT_GENES[6] = { { "now", 0, 3 }, { "threat", 0, 3 }, { "joker", 0, 5 }, { "trade", 0, 4 }, { "base", 0.2, 5 }, { "spread", 0.2, 4 } };
static const Gene RULE_GENES[5] = { { "next", 0, 1.5 }, { "threat", 0, 1.5 }, { "joker", 0, 8 }, { "trade_below", 0, 8 }, { "trade_lead", -10, 20 } };

static Player player_of(int rule, const double *genes, long budget) {
  Player pl = { .budget = budget };
  if (rule) { pl.kind = RULE; memcpy(pl.rule, genes, sizeof pl.rule); }
  else { pl.kind = SOLVER; pl.w = (Weights){ genes[0], genes[1], genes[2], genes[3], genes[4], genes[5] }; }
  return pl;
}

static void print_genes(const double *genes, int n, const Gene *spec) {
  for (int i = 0; i < n; i++) printf("%s%s=%.3f", i ? " " : "", spec[i].name, genes[i]);
}

typedef struct { double genes[6], fitness; } Individual;
static int by_fitness(const void *a, const void *b) {
  double fa = ((const Individual *)a)->fitness, fb = ((const Individual *)b)->fitness;
  return (fa < fb) - (fa > fb);
}

static double clamp(double v, Gene g) { return v < g.lo ? g.lo : v > g.hi ? g.hi : v; }
static double gauss(uint64_t *r) {
  double u = uniform(r) + 1e-12, v = uniform(r);
  return sqrt(-2 * log(u)) * cos(2 * M_PI * v);
}

/*
 * Real-valued GA: tournament selection (3), blend crossover, Gaussian mutation that narrows over
 * the run, two elites. Every generation meets fresh deals (the same for all), so nothing overfits a
 * fixed deal set; the elites are re-scored on the new deals too.
 */
static void evolve(int rule, int pop, int gens, int deals, long budget, uint64_t seed, const Player *opponent) {
  int n = rule ? 5 : 6;
  const Gene *spec = rule ? RULE_GENES : WEIGHT_GENES;
  Individual *now = calloc((size_t)pop, sizeof *now), *next = calloc((size_t)pop, sizeof *next);
  uint64_t r = seed;
  for (int i = 0; i < pop; i++) for (int k = 0; k < n; k++) now[i].genes[k] = spec[k].lo + uniform(&r) * (spec[k].hi - spec[k].lo);
  if (!rule) memcpy(now[0].genes, (double[]){ HEURISTIC.now, HEURISTIC.threat, HEURISTIC.joker, HEURISTIC.trade, HEURISTIC.base, HEURISTIC.spread }, sizeof(double) * 6);
  for (int gen = 0; gen < gens; gen++) {
    uint64_t deal_seed = mix(seed * 1000003ULL + (uint64_t)gen);
    for (int i = 0; i < pop; i++) {
      Player me = player_of(rule, now[i].genes, budget);
      now[i].fitness = versus(&me, opponent, deal_seed, deals);
    }
    qsort(now, (size_t)pop, sizeof *now, by_fitness);
    printf("gen %3d  best %.4f  median %.4f  ", gen, now[0].fitness, now[pop / 2].fitness);
    print_genes(now[0].genes, n, spec);
    printf("\n");
    fflush(stdout);
    double sigma = 0.15 * (1 - 0.8 * gen / (double)gens);
    memcpy(next, now, 2 * sizeof *now);
    for (int i = 2; i < pop; i++) {
      const Individual *pa = NULL, *pb = NULL;
      for (int t = 0; t < 3; t++) { const Individual *c = &now[(int)(uniform(&r) * pop)]; if (!pa || c->fitness > pa->fitness) pa = c; }
      for (int t = 0; t < 3; t++) { const Individual *c = &now[(int)(uniform(&r) * pop)]; if (!pb || c->fitness > pb->fitness) pb = c; }
      for (int k = 0; k < n; k++) {
        double mixw = -0.25 + 1.5 * uniform(&r);
        double v = pa->genes[k] + mixw * (pb->genes[k] - pa->genes[k]);
        if (uniform(&r) < 0.4) v += sigma * (spec[k].hi - spec[k].lo) * gauss(&r);
        next[i].genes[k] = clamp(v, spec[k]);
      }
    }
    Individual *swap = now; now = next; next = swap;
  }
  /* Final: the last population's top 4, re-scored on many fresh deals. */
  uint64_t final_seed = mix(seed ^ 0xf1a1);
  printf("final (%d deals x 2 seats against the opponent):\n", deals * 10);
  for (int i = 0; i < 4 && i < pop; i++) {
    Player me = player_of(rule, now[i].genes, budget);
    printf("  %.4f  ", versus(&me, opponent, final_seed, deals * 10));
    print_genes(now[i].genes, n, spec);
    printf("\n");
  }
  free(now);
  free(next);
}

/* ------------------------------------------------------------------------------- fidelity check */

/*
 * Reads positions from tools/portau-ga/dump.ts (stdin) and compares this port's analysis with the JS
 * solver's, action by action. A first line "weights ..." (the JS HEURISTIC), then one line per position:
 *   board[13] (-1 empty) n0 hand0.. n1 hand1.. s0 s1 t0 t1 turn nout out.. bottom traded nf fresh.. passes depth
 *   nactions then per action: type kind slot win
 */
static int verify(void) {
  Weights w;
  if (scanf(" weights %lf %lf %lf %lf %lf %lf", &w.now, &w.threat, &w.joker, &w.trade, &w.base, &w.spread) != 6) return 2;
  int positions = 0, worst_line = 0;
  double worst = 0;
  int board[SLOTS];
  while (scanf("%d", &board[0]) == 1) {
    for (int i = 1; i < SLOTS; i++) if (scanf("%d", &board[i]) != 1) return 2;
    int hands[2][HAND], n[2], score[2], trades[2], turn, nout, out[56], bottom, traded, nf, fresh[HAND], passes, depth;
    for (int p = 0; p < 2; p++) { if (scanf("%d", &n[p]) != 1) return 2; for (int i = 0; i < n[p]; i++) if (scanf("%d", &hands[p][i]) != 1) return 2; }
    if (scanf("%d %d %d %d %d %d", &score[0], &score[1], &trades[0], &trades[1], &turn, &nout) != 6) return 2;
    for (int i = 0; i < nout; i++) if (scanf("%d", &out[i]) != 1) return 2;
    if (scanf("%d %d %d", &bottom, &traded, &nf) != 3) return 2;
    for (int i = 0; i < nf; i++) if (scanf("%d", &fresh[i]) != 1) return 2;
    if (scanf("%d %d", &passes, &depth) != 2) return 2;
    /* internal(): deck = four of each kind minus every card seen, dead ranks merged. */
    S s;
    memset(&s, 0, sizeof s);
    int counts[14];
    for (int k = 0; k < 14; k++) counts[k] = 4;
    for (int slot = 0; slot < SLOTS; slot++) {
      if (board[slot] < 0) continue;
      s.filled |= 1 << slot;
      if (board[slot] == JOKER) s.jokers |= 1 << slot;
      counts[board[slot]]--;
    }
    for (int p = 0; p < 2; p++) for (int i = 0; i < n[p]; i++) counts[hands[p][i]]--;
    for (int i = 0; i < nout; i++) counts[out[i]]--;
#define CANON(k) ((k) < SLOTS && ((s.filled >> (k)) & 1) && !((s.jokers >> (k)) & 1) ? DEAD : (k))
    for (int k = 0; k < 14; k++) { s.deck[CANON(k)] += (int8_t)counts[k]; s.size += counts[k]; }
    s.bottom = bottom < counts[JOKER] ? bottom : counts[JOKER];
    for (int p = 0; p < 2; p++) for (int i = 0; i < n[p]; i++) insert_sorted(s.hand[p], &s.n[p], CANON(hands[p][i]));
    for (int i = 0; i < nf; i++) insert_sorted(s.fresh, &s.nf, CANON(fresh[i]));
#undef CANON
    s.score[0] = score[0]; s.score[1] = score[1]; s.trades[0] = trades[0]; s.trades[1] = trades[1];
    s.turn = turn; s.traded = traded; s.passes = passes;
    Ranked ranked[40];
    int got_depth, exact;
    int count = analyse(&s, &w, 1L << 40, depth, &memos[0], ranked, &got_depth, &exact);
    int expected;
    if (scanf("%d", &expected) != 1) return 2;
    positions++;
    if (expected != count) { printf("position %d: %d actions here, %d in JS\n", positions, count, expected); return 1; }
    for (int i = 0; i < expected; i++) {
      int type, kind, slot;
      double win;
      if (scanf("%d %d %d %lf", &type, &kind, &slot, &win) != 4) return 2;
      int found = 0;
      for (int j = 0; j < count; j++) {
        Action a = ranked[j].a;
        if (a.type != type || (type != STEAL && type <= TRADE && a.kind != kind) || ((type == PLACE || type == STEAL) && a.slot != slot)) continue;
        found = 1;
        double diff = fabs(ranked[j].win - win);
        if (diff > worst) { worst = diff; worst_line = positions; }
      }
      if (!found) { printf("position %d: JS action %d/%d/%d missing here\n", positions, type, kind, slot); return 1; }
    }
  }
  printf("%d positions, largest difference from JS %.2e (position %d)\n", positions, worst, worst_line);
  return worst < 1e-9 ? 0 : 1;
}

/* ------------------------------------------------------------------------------- main */

static const char *opt(int argc, char **argv, const char *name, const char *fallback) {
  for (int i = 1; i + 1 < argc; i++) if (!strcmp(argv[i], name)) return argv[i + 1];
  return fallback;
}

/* "base", "web", "greedy", "w:now,threat,joker,trade,base,spread" or "rule:r0,r1,r2,r3,r4". */
static Player parse_player(const char *text, long budget) {
  Player pl = { .kind = SOLVER, .w = HEURISTIC, .budget = budget };
  if (!strcmp(text, "web")) pl.kind = WEB;
  else if (!strcmp(text, "greedy")) pl.kind = GREEDY;
  else if (!strncmp(text, "w:", 2)) {
    double *v = &pl.w.now;
    sscanf(text + 2, "%lf,%lf,%lf,%lf,%lf,%lf", v, v + 1, v + 2, v + 3, v + 4, v + 5);
  } else if (!strncmp(text, "rule:", 5)) {
    pl.kind = RULE;
    sscanf(text + 5, "%lf,%lf,%lf,%lf,%lf", pl.rule, pl.rule + 1, pl.rule + 2, pl.rule + 3, pl.rule + 4);
  }
  return pl;
}

int main(int argc, char **argv) {
#ifdef _OPENMP
  threads = omp_get_max_threads();
#endif
  memos = calloc((size_t)threads, sizeof *memos);
  for (int i = 0; i < threads; i++) memos[i].memo = calloc(MEMO_SIZE, sizeof(Entry));
  const char *mode = argc > 1 ? argv[1] : "";
  long budget = atol(opt(argc, argv, "--nodes", "20000"));
  if (!strcmp(mode, "verify")) return verify();
  if (!strcmp(mode, "match")) {
    Player a = parse_player(opt(argc, argv, "--a", "base"), budget);
    Player b = parse_player(opt(argc, argv, "--b", "web"), atol(opt(argc, argv, "--b-nodes", opt(argc, argv, "--nodes", "20000"))));
    int deals = atoi(opt(argc, argv, "--deals", "500"));
    printf("%.4f\n", versus(&a, &b, strtoull(opt(argc, argv, "--seed", "1"), NULL, 10), deals));
    return 0;
  }
  if (!strcmp(mode, "evolve")) {
    int rule = !strcmp(opt(argc, argv, "--what", "weights"), "rule");
    Player opponent = parse_player(opt(argc, argv, "--against", "base"), budget);
    printf("evolving %s against %s, %d threads, %s nodes a move\n", rule ? "the fixed rule" : "the leaf weights", opt(argc, argv, "--against", "base"), threads, opt(argc, argv, "--nodes", "20000"));
    evolve(rule, atoi(opt(argc, argv, "--pop", "24")), atoi(opt(argc, argv, "--gens", "30")), atoi(opt(argc, argv, "--deals", "200")), budget,
      strtoull(opt(argc, argv, "--seed", "315"), NULL, 10), &opponent);
    return 0;
  }
  fprintf(stderr, "usage: portau-ga verify < positions | match --a P --b P [--deals N] | evolve --what weights|rule [--against P]\n");
  return 2;
}

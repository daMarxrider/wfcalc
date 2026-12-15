/**
 * The Portau tab (issues #309, #310). Two views:
 *   play:   the in-game table against the solver (portau-play.js); the advisor is hidden there,
 *           its analyses go to the debug log, window.wfcalcPortau.debug
 *   advise: an in-game position, entered by hand or from a photo, with every move ranked (portau-advise.js)
 * Rules and solver: portau-game.js and portau-solver.js; the search runs in portau-worker.js.
 */
import { legalActions } from './portau-game.js';
import { advice, adviseChanged, photoChosen, renderAdvise, renderPickers, resetAdvice } from './portau-advise.js';
import { play, startMatch, takeTurn } from './portau-play.js';
import { byId } from './portau-ui.js';

let wired = false;

export function showPortauTab() {
  if (wired) return;
  wired = true;
  for (const radio of document.querySelectorAll('input[name="portau-mode"]')) {
    radio.addEventListener('change', () => {
      byId('portau-play').hidden = radio.value !== 'play';
      byId('portau-advise').hidden = radio.value !== 'advise';
      if (radio.value === 'advise') adviseChanged();
    });
  }
  for (const radio of document.querySelectorAll('input[name="pa-count"]')) {
    radio.addEventListener('change', () => {
      advice.counting = radio.value;
      adviseChanged();
    });
  }
  for (const button of document.querySelectorAll('[data-clear]')) {
    button.addEventListener('click', () => {
      advice.hands[Number(button.dataset.clear)] = [];
      adviseChanged();
    });
  }
  for (const id of ['pa-score-0', 'pa-score-1', 'pa-trades-0', 'pa-trades-1']) byId(id).addEventListener('input', adviseChanged);
  byId('pa-photo').addEventListener('change', (event) => {
    const [file] = event.target.files;
    if (file) void photoChosen(file);
    event.target.value = '';
  });
  byId('pa-reset').addEventListener('click', resetAdvice);
  byId('pt-new').addEventListener('click', startMatch);
  byId('pt-trade').addEventListener('click', () => play.selected && takeTurn({ type: 'trade', kind: play.selected.kind }));
  byId('pt-trade-all').addEventListener('click', () => {
    const action = legalActions(play.game).find((a) => a.type === 'tradeAll' || a.type === 'pass');
    if (action) takeTurn(action);
  });
  renderPickers();
  renderAdvise();
  startMatch();
}

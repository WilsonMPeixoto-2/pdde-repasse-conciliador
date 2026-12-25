import { describe, expect, test } from 'vitest';
import { loadHtml } from '../../backend/adapters/html-query';

describe('seletor HTML inerte dos extratores oficiais', () => {
  const html = '<!doctype html><html><head><title>PDDE &amp; SIGEF</title></head><body>'
    + '<div class="grupo"><table id="financeiro"><tr><th>Descrição</th><th>Valor</th></tr>'
    + '<tr><td>Fundação&nbsp;&amp; Ação &#x1F4B0;</td><td> 1.234,56 </td></tr>'
    + '<tr><td>Zero<br>conhecido</td><td>0,00</td></tr>'
    + '<tr><td>Sem cobertura</td><td></td></tr></table></div>'
    + '<div class="grupo"><p><strong>Vigência</strong> 01/01/2026</p></div>'
    + '<a href="?mes=01&amp;ano=2026" hidden>1</a><a>2</a>'
    + '<!-- comentário sem valor --><script>globalThis.__testeParserInerte = 1;</script>'
    + '</body></html>';

  test('mantém entidades, caracteres Unicode, espaços, zero e ausência sem executar HTML', () => {
    const $ = loadHtml(html);
    const rows = $('#financeiro').find('tr').slice(1).toArray().map((row) => (
      $(row).children('td').map((_index, td) => $(td).text()).get()
    ));
    expect(rows).toEqual([
      ['Fundação\u00a0& Ação 💰', ' 1.234,56 '],
      ['Zeroconhecido', '0,00'],
      ['Sem cobertura', ''],
    ]);
    expect($('a').first().attr('href')).toBe('?mes=01&ano=2026');
    expect($('a').slice(1).attr('href')).toBeUndefined();
    expect($('a').first().is('[hidden]')).toBe(true);
    expect($.root().text()).toContain('PDDE & SIGEF');
    expect($.root().text()).not.toContain('comentário sem valor');
    expect((globalThis as Record<string, unknown>).__testeParserInerte).toBeUndefined();
  });

  test('HTML5 corrige tabela sem tbody e preserva ordem, pai, irmão e escopo de seleção', () => {
    const $ = loadHtml(html);
    expect($('#financeiro').find('tbody > tr')).toHaveLength(4);
    expect($('#financeiro').find('tr').first().find('th').first().next('th').text()).toBe('Valor');
    expect($('strong').parent().text()).toBe('Vigência 01/01/2026');
    expect($('#financeiro').closest('.grupo').find('table')).toHaveLength(1);
    expect($('.grupo').find('table, p').map((_index, node) => $(node).text()).get()).toEqual([
      'DescriçãoValorFundação\u00a0& Ação 💰 1.234,56 Zeroconhecido0,00Sem cobertura',
      'Vigência 01/01/2026',
    ]);
  });

  test('deduplica seleções sobrepostas, não inclui o próprio escopo em find e respeita interrupção de each', () => {
    const $ = loadHtml('<section class="scope"><div class="scope"><p>A</p><p>B</p></div><p>C</p></section>');
    expect($('.scope').find('p').map((_index, p) => $(p).text()).get()).toEqual(['A', 'B', 'C']);
    expect($('.scope').first().find('.scope')).toHaveLength(1);
    expect($('p').closest('.scope')).toHaveLength(2);
    expect($('p').first().next('p').text()).toBe('B');
    const visited: string[] = [];
    $('p').each((_index, node) => {
      visited.push($(node).text());
      return false;
    });
    expect(visited).toEqual(['A']);
    expect($('.ausente').attr('id')).toBeUndefined();
    expect($('.ausente').text()).toBe('');
  });

  test('processa documento extenso e aninhado como dados sem desordenar registros', () => {
    const nested = '<div>'.repeat(2_000) + '<span>Conteúdo</span>' + '</div>'.repeat(2_000);
    const rows = Array.from({ length: 500 }, (_, i) => '<tr><td>' + i + '</td><td>0,00</td></tr>').join('');
    const $ = loadHtml(nested + '<table>' + rows + '</table>');
    expect($('span').text()).toBe('Conteúdo');
    const values = $('tr').map((_index, row) => $(row).find('td').first().text()).get();
    expect(values).toEqual(Array.from({ length: 500 }, (_, i) => String(i)));
    expect($('table').find('td').length).toBe(1_000);
  });
});

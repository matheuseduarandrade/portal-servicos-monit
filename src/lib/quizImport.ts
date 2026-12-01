/**
 * quizImport.ts — transforma um texto colado (Word, PDF, WhatsApp, bloco de notas...) em questões do Quiz.
 *
 * Formatos aceitos (pode misturar no mesmo texto):
 *
 *   1. Qual é a capital do Brasil?          ← "1.", "1)", "1 -", "Questão 1", "Pergunta 1:"
 *   A) São Paulo                             ← "A)", "A.", "a)", "(A)", "A -"
 *   B) Brasília
 *   C) Rio de Janeiro
 *   Resposta: B                              ← "Resposta:", "Gabarito:", "Correta:" (letra ou V/F)
 *   Explicação: ...                          ← opcional
 *
 * A correta também pode ser marcada com * ou ✔ antes/depois da alternativa, "(correta)" no fim, ou num
 * bloco "Gabarito: 1-B 2-C 3-V ..." no final do texto.
 *
 * Verdadeiro/Falso: pergunta sem alternativas (ou só com "Verdadeiro" e "Falso"), com "Resposta: V" ou "(F)" no fim.
 * Se a resposta não vier no texto, a questão fica "sem correta" e o administrador clica na certa na pré-visualização.
 */

export type TipoQuestao = 'multipla' | 'vf'

export interface QuestaoParseada {
  tipo: TipoQuestao
  enunciado: string
  opcoes: string[]
  /** índice da alternativa correta; null = falta marcar */
  correta: number | null
  explicacao: string
  /** problemas que impedem salvar (ex.: só 1 alternativa) */
  erros: string[]
  /** observações que não impedem (ex.: resposta ambígua) */
  avisos: string[]
}

const VF: [string, string] = ['Verdadeiro', 'Falso']
const LETRAS = 'abcde'

const RE_QUESTAO = /^(?:(?:quest[aã]o|pergunta|q)\s*\.?\s*(\d{1,3})|(\d{1,3}))\s*[).:\-–—]+\s*(.*)$/i
const RE_QUESTAO_SO_PALAVRA = /^(?:quest[aã]o|pergunta)\s*(\d{1,3})\s*$/i
const RE_OPCAO = /^\(?([a-eA-E])\s*(?:\)|\.|:|-|–|—)\s*(.*)$/
const RE_RESPOSTA = /^(?:gabarito|resposta\s+correta|alternativa\s+correta|resposta|correta|resp)\s*[:=\-–—]?\s*(.*)$/i
const RE_EXPLICACAO = /^(?:explica[cç][aã]o|justificativa|coment[aá]rio|obs(?:erva[cç][aã]o)?)\s*[:\-–—]\s*(.*)$/i
const RE_GABARITO_TITULO = /^gabarito\b\s*[:\-–—]?\s*(.*)$/i
const RE_PAR_GABARITO = /(\d{1,3})\s*[-–—:.)]?\s*([A-Ea-eVvFf])(?![A-Za-zÀ-ÿ])/g
const RE_PAR_LINHA = /^\s*(\d{1,3})\s*[-–—:.)]?\s*([A-Ea-eVvFf])\s*$/

const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim()
const limpa = (s: string) => s.replace(/\s+/g, ' ').trim()

interface Rascunho {
  numero: number | null
  enunciado: string
  opcoes: string[]
  marcadas: number[]      // alternativas marcadas como correta no próprio texto (*, ✔...)
  resposta: string | null // texto depois de "Resposta:"
  explicacao: string
}

const novo = (numero: number | null, enunciado = ''): Rascunho =>
  ({ numero, enunciado, opcoes: [], marcadas: [], resposta: null, explicacao: '' })

/** Lê um valor de resposta ("B", "b)", "Verdadeiro", "F") → { letra | vf } */
function lerResposta(v: string): { idx: number; vf: boolean } | null {
  const t = norm(v).replace(/^[(\[]|[)\].]+$/g, '').trim()
  if (/^(v|verdadeiro|verdadeira|certo|correto)\b/.test(t) && !/^[a-e]\b/.test(t)) return { idx: 0, vf: true }
  if (/^(f|falso|falsa|errado|incorreto)\b/.test(t) && !/^[a-e]\b/.test(t)) return { idx: 1, vf: true }
  const m = t.match(/^([a-e])(?![a-z])/)
  if (m) return { idx: LETRAS.indexOf(m[1]), vf: false }
  return null
}

/** Remove marcas de "esta é a correta" no começo/fim da alternativa. */
function tiraMarca(texto: string): { texto: string; marcada: boolean } {
  let t = texto.trim()
  let marcada = false
  const ini = /^(\*+|✔️?|✓|✅|\[\s*[xX]\s*\]|\(\s*[xX]\s*\))\s*/
  const fim = /\s*(\*+|✔️?|✓|✅|\(\s*correta\s*\)|\[\s*correta\s*\]|-\s*correta)\s*$/i
  if (ini.test(t)) { t = t.replace(ini, ''); marcada = true }
  if (fim.test(t)) { t = t.replace(fim, ''); marcada = true }
  return { texto: t.trim(), marcada }
}

/** Texto → rascunhos + gabarito global (número → resposta). */
function dividir(texto: string): { rascunhos: Rascunho[]; gabarito: Record<number, string> } {
  const linhas = texto.replace(/\r\n?/g, '\n').replace(/\t/g, ' ').split('\n')

  // 1) bloco de gabarito no fim: "Gabarito: 1-A 2-C ..." ou "Gabarito" + um par por linha
  const gabarito: Record<number, string> = {}
  let corte = linhas.length
  for (let i = 0; i < linhas.length; i++) {
    const m = linhas[i].trim().match(RE_GABARITO_TITULO)
    if (!m) continue
    const pares: [number, string][] = []
    const resto = m[1]
    let achou = false
    for (const p of resto.matchAll(RE_PAR_GABARITO)) { pares.push([Number(p[1]), p[2]]); achou = true }
    let fimBloco = i + 1
    if (!achou) {
      while (fimBloco < linhas.length) {
        const l = linhas[fimBloco].trim()
        if (!l) { fimBloco++; continue }
        const p = l.match(RE_PAR_LINHA)
        if (!p) break
        pares.push([Number(p[1]), p[2]]); fimBloco++
      }
    } else {
      // pode continuar nas linhas seguintes
      while (fimBloco < linhas.length) {
        const l = linhas[fimBloco].trim()
        if (!l) { fimBloco++; continue }
        const todos = [...l.matchAll(RE_PAR_GABARITO)]
        if (!todos.length || l.replace(RE_PAR_GABARITO, '').replace(/[\s,;|]+/g, '') !== '') break
        todos.forEach((p) => pares.push([Number(p[1]), p[2]]))
        fimBloco++
      }
    }
    if (pares.length >= 2) {            // um "Gabarito: B" solto (1 par) é resposta da questão, não bloco
      pares.forEach(([n, r]) => { gabarito[n] = r })
      corte = Math.min(corte, i)
      for (let k = i; k < fimBloco; k++) linhas[k] = ''
    }
  }

  const util = linhas.slice(0, corte)
  const numerado = util.some((l) => RE_QUESTAO.test(l.trim()) || RE_QUESTAO_SO_PALAVRA.test(l.trim()))

  const rascunhos: Rascunho[] = []
  let q = null as Rascunho | null
  let ultimo: 'enun' | 'opcao' | 'resp' | 'expl' | null = null
  let brancoAntes = false

  const abrir = (numero: number | null, enun = '') => { q = novo(numero, enun); rascunhos.push(q); ultimo = 'enun' }

  for (const bruto of util) {
    const l = bruto.trim()
    if (!l) { brancoAntes = true; continue }

    const mq = l.match(RE_QUESTAO)
    const mqp = l.match(RE_QUESTAO_SO_PALAVRA)
    // "1)" também pode ser continuação de alternativa numerada; só aceitamos como nova questão se
    // não estivermos no meio de uma alternativa muito curta — na prática números iniciam questão.
    if (mq || mqp) {
      const numero = Number(mqp ? mqp[1] : (mq![1] ?? mq![2]))
      abrir(numero, mq ? mq[3].trim() : '')
      brancoAntes = false
      continue
    }

    if (numerado && !q) { brancoAntes = false; continue }   // título/cabeçalho antes da 1ª questão

    const mo = l.match(RE_OPCAO)
    if (mo) {
      if (!q) abrir(null)
      const cur = q as Rascunho
      // "E) ..." logo após uma questão que já tem 5 alternativas = nova questão sem número (raro): ignora
      const { texto: t, marcada } = tiraMarca(mo[2])
      cur.opcoes.push(t)
      if (marcada) cur.marcadas.push(cur.opcoes.length - 1)
      ultimo = 'opcao'; brancoAntes = false
      continue
    }

    const me = l.match(RE_EXPLICACAO)
    if (me && q) { (q as Rascunho).explicacao = me[1].trim(); ultimo = 'expl'; brancoAntes = false; continue }

    const mr = l.match(RE_RESPOSTA)
    if (mr && q && mr[1].trim() && lerResposta(mr[1])) {
      (q as Rascunho).resposta = mr[1].trim(); ultimo = 'resp'; brancoAntes = false
      continue
    }

    // Linha comum: continuação ou início de questão sem número
    if (!q) { abrir(null, l); brancoAntes = false; continue }
    const cur = q as Rascunho
    const terminou = cur.resposta !== null || ((ultimo === 'opcao' || ultimo === 'expl') && brancoAntes)
    if (!numerado && terminou) { abrir(null, l); brancoAntes = false; continue }
    if (ultimo === 'expl') cur.explicacao = (cur.explicacao + ' ' + l).trim()
    else if (ultimo === 'opcao' && cur.opcoes.length) cur.opcoes[cur.opcoes.length - 1] = (cur.opcoes[cur.opcoes.length - 1] + ' ' + l).trim()
    else cur.enunciado = (cur.enunciado + ' ' + l).trim()
    brancoAntes = false
  }
  return { rascunhos, gabarito }
}

function fechar(r: Rascunho, pos: number, gabarito: Record<number, string>): QuestaoParseada {
  const erros: string[] = []
  const avisos: string[] = []
  let enunciado = limpa(r.enunciado)
  let opcoes = r.opcoes.map(limpa)
  let marcadas = r.marcadas.slice()

  // V/F: sem alternativas, ou só "Verdadeiro" e "Falso"
  let tipo: TipoQuestao = 'multipla'
  if (opcoes.length === 0) tipo = 'vf'
  else if (opcoes.length === 2) {
    const [a, b] = opcoes.map((o) => norm(o).replace(/[.;]+$/, ''))
    if ((a === 'verdadeiro' && b === 'falso') || (a === 'falso' && b === 'verdadeiro') || (a === 'v' && b === 'f') || (a === 'f' && b === 'v')) {
      tipo = 'vf'
      if (a === 'falso' || a === 'f') marcadas = marcadas.map((i) => 1 - i)   // reordena para Verdadeiro, Falso
    }
  }

  let correta: number | null = null

  // V/F: "(V)" ou "(F)" no fim do enunciado
  if (tipo === 'vf') {
    opcoes = [...VF]
    const m = enunciado.match(/\s*[(\[]\s*(v|f|verdadeiro|falso)\s*[)\]]\s*[.?]?\s*$/i)
    if (m) {
      correta = /^v/i.test(m[1]) ? 0 : 1
      enunciado = enunciado.slice(0, m.index).trim()
    }
  }

  if (marcadas.length) {
    correta = marcadas[0]
    if (marcadas.length > 1) avisos.push('Mais de uma alternativa marcada como correta — escolha a certa.'), correta = null
  }

  const resposta = r.resposta ?? (gabarito[r.numero ?? pos + 1] ?? null)
  if (resposta !== null && correta === null) {
    const lida = lerResposta(resposta)
    if (!lida) avisos.push(`Não entendi a resposta "${resposta}".`)
    else if (tipo === 'vf') correta = lida.idx <= 1 ? lida.idx : null
    else if (lida.vf) avisos.push('A resposta é V/F, mas a questão tem alternativas A–E.')
    else if (lida.idx < opcoes.length) correta = lida.idx
    else avisos.push(`A resposta ${resposta.toUpperCase()} não existe nesta questão.`)
  }

  if (!enunciado) erros.push('Sem enunciado.')
  else if (enunciado.length > 500) erros.push(`Enunciado muito longo (${enunciado.length}/500 caracteres).`)
  if (tipo === 'multipla') {
    if (opcoes.length < 2) erros.push('Precisa de pelo menos 2 alternativas.')
    if (opcoes.length > 5) erros.push(`Tem ${opcoes.length} alternativas (o máximo é 5, de A a E).`)
    if (opcoes.some((o) => !o)) erros.push('Há alternativa vazia.')
    if (opcoes.some((o) => o.length > 200)) erros.push('Há alternativa com mais de 200 caracteres.')
  }
  return { tipo, enunciado, opcoes, correta, explicacao: limpa(r.explicacao), erros, avisos }
}

export function parsearQuestoes(texto: string): QuestaoParseada[] {
  if (!texto.trim()) return []
  const { rascunhos, gabarito } = dividir(texto)
  return rascunhos
    .filter((r) => r.enunciado.trim() || r.opcoes.length)
    .map((r, i) => fechar(r, i, gabarito))
}

/** Uma questão está pronta para salvar quando não tem erro e tem a correta definida. */
export const questaoPronta = (q: QuestaoParseada) => q.erros.length === 0 && q.correta !== null

/** Reparte as questões entre os níveis de forma equilibrada (10 → 4/3/3, 30 → 10/10/10), na ordem do texto. */
export function distribuirNiveis<T extends string>(total: number, niveis: readonly T[]): T[] {
  const base = Math.floor(total / niveis.length)
  const extra = total % niveis.length
  const out: T[] = []
  niveis.forEach((n, i) => { for (let k = 0; k < base + (i < extra ? 1 : 0); k++) out.push(n) })
  return out
}

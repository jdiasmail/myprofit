// Sequência de teste possível para os totais fornecidos. Não representa notas reais.
// As operações de cada bloco foram decompostas em centavos para evitar arredondar
// dízimas em preços de entrada; assim a reconciliação dos totais deve ser exata.
export const ibitTrades = [
  ['BUY', '4330', '44.14'],
  ['BUY', '185', '44.15'],
  ['SELL', '2280', '38.08'],
  ['SELL', '2235', '38.09'],
  ['BUY', '1820', '27.58'],
  ['BUY', '1980', '27.59'],
] as const

// Oráculo independente calculado com frações dos totais informados, não pelo motor.
export const ibitExpected = {
  bought: '8315',
  sold: '4515',
  purchases: '304117.75',
  sales: '171953.55',
  quantity: '3800',
  cost: '104823.8',
  realized: '-27340.4',
  average: '27.58521053',
  historicBuy: '36.57459411',
  historicSell: '38.08495017',
  net: '132164.2',
  breakEven: '34.78005263',
  btc: '2.14985',
  averageBtc: '48758.66',
  breakEvenBtc: '61476.01',
  registeredDirect: '1.00504379',
  registeredTotal: '3.15489379',
  reconciledTotal: '3.26652056',
  reconciledCost: '156147.209955225344',
  reconciledAverage: '47802.30',
} as const

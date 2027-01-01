/**
 * Tabela da página de agendamento (preços vigentes em 27/12/2026). O valor que chega na mensagem é
 * texto do cliente, que pode ser alterado antes do envio: só vale o que bater com esta tabela.
 * Ordem dos preços: hatch, SUV/sedan, caminhonete, moto. `null` = não se aplica; "c" = a consultar.
 * Ao mudar os preços na página, mudar aqui também.
 */
type Price = Array<number | null> | "c";
const all = (p: number): Price => [p, p, p, null];

const VEHICLES = ["hatch", "suv / sedan", "caminhonete", "moto"];

const PRICES: Record<string, Price> = {
  "Pacote Bronze": [100, 140, 200, null],
  "Pacote Silver": [140, 180, 300, null],
  "Pacote Gold": [200, 240, 400, null],
  "Lavação interna": [70, 70, 100, null],
  "Lavação externa sem cera": [60, 60, 80, null],
  "Lavação externa com cera líquida": [80, 80, 100, null],
  "Lavação externa com cera pasta": [100, 100, 120, null],
  "Moto pequena": [null, null, null, 100],
  "Moto grande": [null, null, null, 180],
  "Só adicionais, sem lavação": [0, 0, 0, 0],
  "Remoção de chuva ácida: para-brisa": all(60),
  "Remoção de chuva ácida: carro todo": all(100),
  "Glaco / cristalização: para-brisa": all(100),
  "Glaco / cristalização: carro todo": all(300),
  "Polimento comercial": all(600),
  "Polimento técnico": all(1000),
  "Vitrificação 1 ano (sob consulta)": all(1199),
  "Vitrificação 2 anos (sob consulta)": all(1599),
  "Vitrificação 4 anos (sob consulta)": all(2199),
  "Higienização interna completa": all(600),
  "Higienização com troca de feltro": all(1000),
  "Higienização de 1 banco": all(250),
  "Hidratação de couro": all(150),
  "Revitalização dos plásticos": all(100),
  "Sanitização por ozônio": all(200),
  "Lavagem de motor": all(200),
  "Revitalização de farol": all(350),
  "Lavação do chassi": "c",
  "Martelinho de ouro": "c",
  "PPF (película de proteção da pintura)": "c",
  "Película profissional (3 anos), carro todo menos para-brisa": all(600),
  "Película carbono (5 anos), carro todo menos para-brisa": all(750),
  "Película nano cerâmica (5 anos), carro todo menos para-brisa": all(950),
  "Película profissional (3 anos), para-brisa": all(350),
  "Película carbono (5 anos), para-brisa": all(450),
  "Película nano cerâmica (5 anos), para-brisa": all(550),
};

export interface PriceCheck {
  /** `null` quando algum serviço, veículo ou total não confere com a tabela. */
  total: number | null;
  hasQuoteItems: boolean;
}

export function checkPrice(vehicle: string, services: string[], informedTotal: number | null): PriceCheck {
  const v = vehicle.trim().toLowerCase();
  const index = VEHICLES.findIndex((name) => v === name || v.startsWith(`${name} (`));
  let total = 0;
  let hasQuoteItems = false;
  if (index < 0 || services.length === 0) return { total: null, hasQuoteItems };
  for (const service of services) {
    const price = Object.hasOwn(PRICES, service) ? PRICES[service] : undefined;
    if (price === "c") {
      hasQuoteItems = true;
      continue;
    }
    const value = price?.[index];
    if (value === undefined || value === null) return { total: null, hasQuoteItems };
    total += value;
  }
  return { total: informedTotal === total ? total : null, hasQuoteItems };
}

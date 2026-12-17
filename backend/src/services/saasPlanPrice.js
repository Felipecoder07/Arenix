function valorDoCiclo(plano, ciclo) {
  return ciclo === 'anual' ? plano.valor_anual * 12 : plano.valor_mensal;
}

function planoPublico(plano) {
  return { ...plano, valor_mensal: plano.valor_mensal / 100, valor_anual: plano.valor_anual / 100 };
}

module.exports = { valorDoCiclo, planoPublico };

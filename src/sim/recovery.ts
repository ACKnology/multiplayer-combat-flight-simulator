/**
 * Relógio de RECUPERAÇÃO do cenário (prédios/estruturas destruídos,
 * crateras de pista, SAMs, aeronaves estacionadas...).
 *
 * Em GUERRA declarada (tecla *) nada se recupera: o relógio PAUSA.
 * Ao cessar-fogo, a contagem RETOMA DE ONDE PAROU — o tempo em guerra
 * não conta, mas também não zera o prazo: quem tinha 30 s restantes
 * continua com 30 s; o que foi destruído durante a guerra começa a
 * contar o prazo cheio só depois do cessar-fogo.
 *
 * Implementação: todos os prazos de recuperação são gravados e lidos
 * neste "tempo efetivo" (tempo real menos o total passado em guerra),
 * então nenhum chamador precisa ajustar deadline por deadline.
 * Módulo puro (sem THREE) p/ testar em node.
 */
export class RecoveryClock {
  private war = false;
  private warSince = 0;
  private warTotalMs = 0;

  get warDeclared(): boolean {
    return this.war;
  }

  /** declara guerra / cessar-fogo no instante `now` (ms, performance.now) */
  setWar(on: boolean, now: number) {
    if (on === this.war) return;
    if (on) {
      this.warSince = now;
      this.war = true;
    } else {
      this.warTotalMs += Math.max(0, now - this.warSince);
      this.war = false;
    }
  }

  /** tempo efetivo de recuperação: congela enquanto a guerra durar */
  effectiveNow(now: number): number {
    return now - this.warTotalMs - (this.war ? Math.max(0, now - this.warSince) : 0);
  }
}

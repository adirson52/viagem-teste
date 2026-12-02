# Viagem Teste 0.2

Frontend estático da master consentida. A página inicial oferece o APK e um único campo de senha. O acompanhamento só é ativado por `config.json` com `apiVersion: 2`, `ready: true` e uma API HTTPS válida. Configuração incompleta mostra "Serviço não ativado"; não há vínculo simulado nem campos para o usuário configurar servidor ou credenciais.

Após o login: seleção do celular, mapa geográfico, tabela de posições dos últimos 30 dias (até 1.440 pontos), estado do compartilhamento e pedidos de câmera, microfone ou ambos. O aparelho precisa aceitar cada pedido em até dois minutos. A sessão dura no máximo dez minutos. A master só recebe mídia; não solicita câmera, microfone ou localização deste navegador.

O token fica apenas em memória. Sair, expirar o acesso ou ficar dez minutos sem uso limpa aparelho, mapa, histórico e mídia; respostas antigas são abortadas ou ignoradas. Polling não renova o prazo de inatividade. Trocar de aparelho também encerra a reprodução e descarta respostas do aparelho anterior. Uma perda de controle por 30 segundos encerra a reprodução local; o APK aplica seu próprio limite de controle.

O WebRTC usa exclusivamente `iceServers` fornecidos pela API e enfileira ICE anterior ao SDP remoto. A interface informa quando não há retransmissão TURN configurada. Conexão em redes da viagem, incluindo China/Holafly, e funcionamento físico com tela bloqueada ainda precisam de verificação.

## Mapa

Renderizador Web Mercator local, sem biblioteca ou fonte externa. Carrega apenas os tiles visíveis de `https://tile.openstreetmap.org`, com atribuição e cache normal do navegador. Política conferida em 02/12/2026: [Tile Usage Policy](https://operations.osmfoundation.org/policies/tiles/). O navegador envia apenas a origem da página como referência; tokens e coordenadas não são colocados na URL da página. Os tiles consultados revelam ao provedor a área exibida.

Se a base cartográfica falhar, mantém os pontos em projeção geográfica e a tabela de coordenadas, com aviso explícito. Não faz download antecipado nem cria pacote de mapas offline. Nenhuma posição ou tile é carregado antes do login.

## Diagnóstico 0.1 preservado

`diagnostico.html` e `diagnostico.js` leem JSON localmente e oferecem o exemplo sintético e o APK 0.1. Essa página não tem login nem envio online. `report.js`, `example.json`, `styles.css` e o antigo `app.js` foram preservados; a nova página não carrega o antigo controlador online.

## Verificação

Na raiz do projeto: `node --test tests/web-v2.test.mjs tests/map-v2.test.mjs tests/master-races-v2.test.mjs tests/report.test.mjs`. Testes de expiração, isolamento, respostas tardias, autorização de sensores, fila ICE e projeção cartográfica foram observados em RED e depois GREEN. A regressão de encerramento executa os handlers reais de `master.js`: uma resposta tardia de A não pode encerrar B nem sobrescrever o novo pedido ainda em voo; erros da operação atual continuam visíveis.

Prévia local: `python server_http.py --demo --preview --port 8768`. A exceção HTTP exige `development: true`, página em loopback e endpoint na mesma origem. Essa exceção não ativa HTTP na página pública. A fixture `tests/fixtures/rtc-v2.html`, servida somente como `/demo-phone.html` na prévia, cria vídeo de canvas e áudio de oscilador após um clique de aceite. Ela fica fora de `web/` e não deve ser publicada.

Não há dependências de CDN, armazenamento de mídia, relatórios reais ou segredos neste diretório.

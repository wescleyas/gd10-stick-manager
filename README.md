# GD10 Card Manager

Aplicativo web para verificar, corrigir, testar e preparar cartões de memória para Game Stick GD10.

## O que faz

- **Diagnóstico**: lê a pasta do cartão, detecta problemas de estrutura/arquivos e aplica correções seguras (pastas, config, índice, organização de ROMs soltas).
- **Simulador TV**: simula o boot/menu do game stick usando os arquivos reais do cartão e testa a leitura das ROMs.
- **Criar GD10**: gera a estrutura de pastas/configuração em um cartão zerado.
- **Jogos**: adiciona e remove ROMs do cartão de forma direta.

## Rodar

```bash
npm install
npm run dev
```

Abra no **Chrome** ou **Edge** (desktop). A seleção do cartão usa a File System Access API (`showDirectoryPicker`), que funciona em contexto seguro (`localhost`).

## Limites reais

- O navegador acessa arquivos/pastas, não setores brutos do SD. Corrupção física do cartão precisa de ferramenta do sistema.
- O simulador valida boot/menu/leitura dos arquivos; não é emulação do hardware GD10.
- Firmware/BIOS proprietário do GD10 não é incluído. A estrutura e os jogos são preparados no cartão; o pack base pode ser importado pela aba "Criar GD10".

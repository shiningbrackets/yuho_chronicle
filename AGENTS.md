# AGENTS.md

이 저장소에서 작업하는 에이전트를 위한 규칙입니다.

## 커밋과 푸시

- **커밋·푸시는 사용자에게 먼저 물어보고 진행한다.**
  사용자가 명시적으로 요청하거나 확인해 주기 전에는 `git commit`, `git push`를 실행하지 않는다.
- **리베이스 없이 푸시한다.**
  - `git pull --rebase`, `git rebase` 등으로 히스토리를 다시 쓰지 않는다.
  - 푸시가 거부되면(원격에 새 커밋이 있는 경우) 임의로 rebase/merge 하지 말고,
    거부된 사실과 원격 변경 내용을 사용자에게 알린 뒤 어떻게 진행할지 묻는다.
  - 사용자가 승인하면 `git push`만 실행한다.
- 이 PC의 GitHub 원격은 SSH(`git@github.com:shiningbrackets/<repo>.git`)를 사용한다.

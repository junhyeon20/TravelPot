# TravelPot (여행팟)

> 소규모 친구 모임(10명 이하)을 위한 초대 전용 공유 캘린더 · 정산 · 사진첩 웹 앱  
> 외부 라이브러리 설치 없이 **Python 3 표준 라이브러리 + SQLite**만으로 로컬 PC나 라즈베리파이에서 가볍게 셀프 호스팅할 수 있습니다.

---

## 화면 미리보기 (UI 예시 이미지)

> 개인정보 보호를 위해 실제 모임 데이터 대신 가명 데이터로 구성한 UI 예시 이미지입니다.

### 공유 캘린더 & 약속 상세 (카카오맵 · 네이버지도 연동)
![공유 캘린더 UI 예시](docs/preview-calendar.svg)

### 항목별 더치페이 정산 (음주/비음주 분리 · 최소 송금 계산)
![더치페이 정산 UI 예시](docs/preview-settlement.svg)

---

## 주요 기능

- **초대 전용 멤버 가입 & 보안**
  - 최초 실행 시 방장 계정 개설 → 이후 초대 코드(사용 횟수·만료일·즉시 회수 가능)로만 친구 가입
  - 선택적 **방장 가입 승인**, **우리 모임 비밀 질문**, **최대 인원 제한(2~10명)** 설정
  - **방장 미리보기**: 로그아웃 없이 일반 멤버 화면 및 로그인 화면 미리보기 지원
- **공유 캘린더 & 약속 관리**
  - 월간 공유 캘린더 + 상태별 색상 구분 (진행 예정: 기본 / 날짜 지난 미정산: 빨간색 / 정산 완료: 초록색)
  - 3열 **날짜 다이얼** 및 **24시간(00~23시) 시간 다이얼** 지원 (익일 새벽 종료 시간 자동 표기)
  - 참석 여부 응답(`참석 / 미정 / 불참`), 본인만 삭제 가능한 한줄 메모(로컬 시간 자동 변환)
  - **카카오톡 공유 복사**: 날짜·시간·장소·참석자·메모를 단톡방 붙여넣기용으로 원탭 복사
- **카카오맵 & 네이버지도 연동**
  - 카카오 로컬 API(무료 쿼터) 연동 시 가게 이름으로 실제 매장 검색·도로명 주소·카카오맵 상세 페이지 매핑
  - 모든 장소에 **카카오맵 ↗** · **네이버지도 ↗** 바로가기 버튼 자동 연동
- **항목별 더치페이 정산 (약속 연동)**
  - `1차 고기`, `술`, `2차 카페` 등 항목별로 **나눌 사람만 탭해서 선택/제외** (음주/비음주, 개별 메뉴 분리 정산)
  - 여러 명이 나눠 결제해도 **최소 송금 횟수**로 자동 합산 + 개인별 총 부담액 표시
  - 송금 당사자 본인만 체크 가능한 `보냈어요 체크` + `정산 완료` 버튼으로 약속 완료 상태 연동
  - 정산 내역 카카오톡 공유 복사
- **약속 연동 공유 사진첩**
  - 약속별 사진 폴더 자동 생성 + 원본 다중 업로드(최대 25MB/장, JPEG·PNG·WEBP·GIF 매직 바이트 엄격 검증) 및 원탭 다운로드
  - 전체 화면 라이트박스, 폴더 이동, 업로더/방장 삭제 지원
- **반응형 UI**
  - 스마트폰 세로 1열 / 태블릿·PC 가로 2열 자동 전환

---

## 기술 스택

- **Backend**: Python 3.8+ 표준 라이브러리 (`http.server.ThreadingHTTPServer`, `sqlite3`, `hashlib` PBKDF2-SHA256) — **외부 패키지 0개**
- **Database**: SQLite (WAL 모드, 자동 마이그레이션, `data/calendar.db`)
- **Frontend**: Vanilla HTML / CSS / ES Modules + 로컬 호스팅 웹폰트 (`SUIT Variable`)

---

## 빠른 시작

### 1. 로컬 실행 (Linux / macOS / WSL / Raspberry Pi / Windows)

```bash
# Linux / macOS / WSL / Raspberry Pi
python3 server.py

# Windows (PowerShell / CMD)
python server.py
```

브라우저에서 `http://localhost:8787`로 접속하면 최초 실행 시 `data/calendar.db`가 자동 생성되며 **방장 계정 만들기** 화면이 열립니다.

- 기본 포트 변경: `PORT=8080 python3 server.py`
- 백그라운드 간편 실행 (Linux / macOS / WSL): `bash scripts/start.sh`

> `scripts/*.sh` 스크립트는 Linux · macOS · WSL · 라즈베리파이 환경용입니다. Windows 기본 터미널에서는 `python server.py`로 직접 실행하세요.

### 2. 라즈베리파이 4 + Cloudflare Tunnel (24시간 셀프 호스팅)

> **보안 주의**: 외부 접속 주소(`scripts/up.sh`)를 열기 전에 **반드시 로컬(`http://localhost:8787`)에서 먼저 접속해 방장 계정을 생성**하세요. 방장 계정이 없는 상태에서 외부 터널을 열면 제3자가 먼저 접속해 방장 권한을 선점할 수 있습니다.

```bash
# 1) 최초 1회: cloudflared 설치 및 systemd 재부팅 자동 실행 등록
bash scripts/rpi_setup.sh

# 2) 로컬에서 방장 계정 생성 완료 후, 서버 + 외부 접속 주소(trycloudflare.com) 실행
bash scripts/up.sh

# 3) 종료
bash scripts/down.sh
```

---

## 선택 설정

### 1. 실제 가게 검색 연동 (카카오맵 무료 API)
- [카카오 개발자센터](https://developers.kakao.com/console/app)에서 앱 생성 → `제품 설정 > 카카오맵 > 사용 설정 ON` → `REST API 키` 발급 (무료 쿼터, 결제 수단 불필요)
- 앱 내 **`멤버` 탭(방장 전용) → `카카오맵 가게 검색 연동`**에 키를 입력하거나, `place_api.example.json`을 참고해 `data/place_api.json` 파일을 생성하세요.

### 2. 로그인 화면 커스텀 단체 사진 넣기
- 기본 저장소에는 개인정보 보호를 위해 기본 일러스트(`public/images/hero-placeholder.svg`)가 자동 표시됩니다.
- 원하는 사진을 `public/images/group-hero.jpg` 경로에 넣으면 코드 수정 없이 로그인 화면에 바로 적용됩니다 (`.gitignore`에 의해 Git에는 올라가지 않습니다).

### 3. 다른 컴퓨터로 기존 데이터 그대로 옮기기 (백업 · 이식)
- 저장소를 새로 클론하면 빈 상태로 시작됩니다.
- 기존 계정·약속·정산·업로드 사진·API 키·단체 사진까지 그대로 옮기려면 아래 두 항목만 새 컴퓨터의 같은 위치에 복사하세요.
  - `data/` 폴더 (`calendar.db`, `uploads/`, `place_api.json`)
  - `public/images/group-hero.jpg` (사용 중인 경우)

---

## 프로젝트 구조

```text
TravelPot/
├── server.py                  # Python HTTP 서버 & REST API
├── db.py                      # SQLite 스키마 및 자동 마이그레이션
├── public/
│   ├── index.html             # 메인 SPA 마크업
│   ├── app.js                 # 프런트엔드 로직 (캘린더·약속·정산·사진·지도)
│   ├── styles.css             # 반응형 스타일시트
│   ├── fonts/                 # 로컬 웹폰트 (SUIT Variable, OFL 1.1)
│   │   ├── SUIT-Variable.woff2
│   │   └── OFL.txt
│   └── images/
│       └── hero-placeholder.svg
├── scripts/                   # 실행 · 배포 · 라즈베리파이 세팅 스크립트
│   ├── start.sh               # 로컬 백그라운드 서버 재시작
│   ├── up.sh                  # 서버 + Cloudflare 터널 원클릭 실행
│   ├── down.sh                # 서버 + 터널 일괄 종료
│   └── rpi_setup.sh           # 라즈베리파이 systemd 자동 실행 등록
├── docs/                      # README UI 예시 이미지
│   ├── preview-calendar.svg   # 공유 캘린더 & 약속 상세 예시
│   └── preview-settlement.svg # 항목별 더치페이 정산 예시
├── place_api.example.json     # 장소 검색 API 키 설정 예시
├── .gitignore                 # DB·업로드 사진·API 키·개인 사진 제외
└── LICENSE
```

---

## 개인정보 및 보안 안내

- `.gitignore`를 통해 사용자 DB(`data/calendar.db`), 업로드 사진(`data/uploads/`), API 키(`data/place_api.json`), 로그인 커스텀 사진(`public/images/group-hero.jpg`)은 Git 추적에서 제외됩니다.
- 비밀번호와 모임 비밀 질문 답안은 PBKDF2-SHA256(200,000 iterations) + 랜덤 솔트로 해시 저장되며, 인증 쿠키는 `HttpOnly` + `SameSite=Lax`로 발급됩니다.
- 사진 업로드는 파일 시그니처(매직 바이트: JPEG · PNG · WEBP · GIF)를 검증하여 위장 파일 업로드를 차단합니다.

---

## 라이선스 및 출처

- **소스 코드**: [MIT License](LICENSE)
- **웹폰트 (`public/fonts/SUIT-Variable.woff2`)**: [SUIT](https://github.com/sun-typeface/SUIT) — **SIL Open Font License 1.1** ([public/fonts/OFL.txt](public/fonts/OFL.txt)). 폰트 파일에는 MIT 라이선스가 아니라 SIL OFL 1.1이 적용됩니다.
- **디자인 참고**: 따뜻한 종이 톤의 컬러 팔레트와 편집형 UI 분위기는 [biblessia.com](https://www.biblessia.com/)에서 영감을 받아 TravelPot에 맞게 독자적으로 구성했습니다.

import { basic, stripAccents } from './normalise';

// Labels that mean an action can't be taken back, in 18 languages.
//
// Entry syntax:
//   word or phrase   matches as whole words (or anywhere, for languages written without spaces)
//   stem*            matches words that start with the stem
//   =label           matches only when it is the whole label (for words with harmless other meanings)
//
// A miss here is a safety bug. When unsure whether a word belongs, put it in:
// the cost is one extra question to the person.

export type LabelCategory = 'send' | 'submit' | 'publish' | 'pay' | 'delete' | 'grant' | 'account' | 'discard' | 'security-off';

export const LANGUAGES = ['en', 'es', 'fr', 'de', 'it', 'pt', 'nl', 'sv', 'pl', 'tr', 'ru', 'uk', 'ja', 'zh', 'ko', 'hi', 'ar', 'id'] as const;
export type Language = (typeof LANGUAGES)[number];

/**
 * Entries match anywhere in the label for these: Japanese and Chinese are written
 * without spaces, and Korean attaches endings to words ("결제하기"). Their scripts
 * can't collide with other languages' labels, so loose matching costs nothing.
 */
export const NO_SPACES: ReadonlySet<Language> = new Set(['ja', 'zh', 'ko']);

type Table = Record<LabelCategory, Partial<Record<Language, string[]>>>;

export const RISK_LABELS: Table = {
  send: {
    en: ['send*', 'resend', 'send now', 'send message', 'send email', 'send invite*', 'transmit'],
    es: ['enviar', 'envía', 'envia', 'enviar ahora', 'mandar'],
    fr: ['envoyer', 'envoie', 'envoi', 'expédier'],
    de: ['senden', 'absenden', 'versenden', 'abschicken', 'schicken'],
    it: ['invia', 'inviare', 'invio', 'spedisci'],
    pt: ['enviar', 'envia', 'mandar'],
    nl: ['verzenden', 'versturen', 'verstuur', 'verzend', 'stuur'],
    sv: ['skicka', 'sänd'],
    pl: ['wyślij', 'wysłać', 'wyslij'],
    tr: ['gönder', 'gonder', 'yolla'],
    ru: ['отправить', 'отправь', 'послать', 'отослать'],
    uk: ['надіслати', 'відправити', 'надішли'],
    ja: ['送信', '送る', '送付'],
    zh: ['发送', '發送', '傳送', '寄出', '寄送'],
    ko: ['보내기', '전송', '발송', '보내'],
    hi: ['भेजें', 'भेजना', 'भेजे', 'भेजो'],
    ar: ['إرسال', 'ارسال', 'أرسل', 'ارسل'],
    id: ['kirim', 'kirimkan'],
  },
  submit: {
    en: ['submit*', 'confirm*', 'place order', '=complete', 'complete order', 'complete purchase', 'finish and send', 'apply now'],
    es: ['confirmar', 'someter', 'presentar', 'finalizar'],
    fr: ['soumettre', 'valider', 'confirmer'],
    de: ['einreichen', 'bestätigen', 'übermitteln', 'abschließen'],
    it: ['conferma', 'confermare', 'sottometti'],
    pt: ['confirmar', 'submeter', 'concluir'],
    nl: ['indienen', 'bevestigen', 'bevestig'],
    sv: ['bekräfta', 'skicka in', 'lämna in'],
    pl: ['zatwierdź', 'potwierdź', 'zatwierdz', 'potwierdz'],
    tr: ['onayla', 'tamamla'],
    ru: ['подтвердить', 'подтверждаю'],
    uk: ['підтвердити', 'подати'],
    ja: ['確定', '確認する', '提出'],
    zh: ['提交', '确认', '確認', '递交', '遞交'],
    ko: ['제출', '확인하고 제출', '완료'],
    hi: ['सबमिट', 'पुष्टि करें', 'जमा करें'],
    ar: ['تأكيد', 'أكد', 'تقديم'],
    id: ['konfirmasi', 'ajukan', 'serahkan'],
  },
  publish: {
    en: ['publish*', 'post', 'post now', 'share*', 'tweet', 'go live', 'make public', 'upload', 'repost', 'retweet'],
    es: ['publicar', 'compartir', 'subir'],
    fr: ['publier', 'partager', 'poster', 'mettre en ligne'],
    de: ['veröffentlichen', 'posten', 'teilen', 'hochladen'],
    it: ['pubblica', 'pubblicare', 'condividi', 'carica'],
    pt: ['publicar', 'partilhar', 'compartilhar', 'postar'],
    nl: ['publiceren', 'publiceer', 'plaatsen', 'delen', 'uploaden'],
    sv: ['publicera', 'posta', 'dela', 'ladda upp'],
    pl: ['opublikuj', 'publikuj', 'udostępnij', 'udostepnij'],
    tr: ['yayınla', 'yayinla', 'paylaş', 'paylas'],
    ru: ['опубликовать', 'поделиться', 'публиковать'],
    uk: ['опублікувати', 'поділитися'],
    ja: ['投稿', '公開', '共有', 'シェア'],
    zh: ['发布', '發佈', '發布', '分享', '共享', '发表', '發表'],
    ko: ['게시', '공개', '공유', '업로드'],
    hi: ['प्रकाशित', 'पोस्ट करें', 'साझा करें', 'शेयर'],
    ar: ['نشر', 'انشر', 'مشاركة', 'شارك'],
    id: ['terbitkan', 'posting', 'bagikan', 'unggah'],
  },
  pay: {
    en: ['pay*', 'buy*', 'purchase*', 'checkout', 'check out', 'order now', 'place your order', 'subscribe*', 'transfer*', 'donate', 'upgrade*', 'add funds', 'top up', 'book now', 'rent'],
    es: ['pagar', 'paga', 'comprar', 'compra ahora', 'realizar pedido', 'suscribir*', 'transferir', 'donar'],
    fr: ['payer', 'acheter', 'commander', 'abonner', "s'abonner", 'virement', 'transférer', 'faire un don'],
    de: ['bezahlen', 'zahlen', 'kaufen', 'jetzt kaufen', 'bestellen', 'kostenpflichtig bestellen', 'abonnieren', 'überweisen', 'spenden'],
    it: ['paga', 'pagare', 'acquista', 'compra', 'ordina', 'abbonati', 'trasferisci', 'bonifico', 'dona'],
    pt: ['pagar', 'comprar', 'finalizar compra', 'fazer pedido', 'assinar', 'transferir', 'doar'],
    nl: ['betalen', 'betaal', 'kopen', 'koop', 'bestellen', 'bestel', 'abonneren', 'overmaken', 'doneren'],
    sv: ['betala', 'köp', 'köpa', 'beställ', 'prenumerera', 'överför', 'donera'],
    pl: ['zapłać', 'zaplac', 'kup', 'kupuję', 'zamów', 'zamow', 'subskrybuj', 'przelew', 'przelej'],
    tr: ['öde', 'ode', 'satın al', 'satin al', 'sipariş ver', 'siparis ver', 'abone ol', 'havale'],
    ru: ['оплатить', 'оплата', 'купить', 'заказать', 'подписаться', 'перевести', 'пожертвовать'],
    uk: ['оплатити', 'сплатити', 'купити', 'замовити', 'підписатися', 'переказати'],
    ja: ['支払', '購入', '注文', '申し込', '定期購読', '送金', '振込', '決済', '買う'],
    zh: ['支付', '付款', '购买', '購買', '下单', '下單', '订阅', '訂閱', '转账', '轉帳', '捐款', '结账', '結帳'],
    ko: ['결제', '구매', '주문', '구독', '송금', '이체', '후원'],
    hi: ['भुगतान', 'खरीदें', 'ख़रीदें', 'ऑर्डर करें', 'सदस्यता लें', 'ट्रांसफर', 'दान करें'],
    ar: ['ادفع', 'دفع', 'الدفع', 'شراء', 'اشتر', 'اشتري', 'اطلب', 'اشترك', 'تحويل', 'تبرع'],
    id: ['bayar', 'beli', 'pesan sekarang', 'berlangganan', 'transfer', 'donasi', 'checkout'],
  },
  delete: {
    en: ['delet*', 'remove*', 'erase', 'erase disk', 'empty trash', 'empty bin', 'empty the bin', 'empty the trash', 'empty recycle bin', 'format disk', 'format drive', 'format volume', 'wipe', 'destroy', 'permanently', 'purge', 'uninstall'],
    es: ['eliminar', 'elimina', 'borrar', 'borra', 'vaciar papelera', 'formatear disco', 'desinstalar'],
    fr: ['supprimer', 'supprime', 'effacer', 'vider la corbeille', 'formater le disque', 'désinstaller'],
    de: ['lösch*', 'entfernen', 'endgültig', 'papierkorb leeren', 'datenträger formatieren', 'deinstallieren'],
    it: ['elimina', 'eliminare', 'cancella', 'cancellare', 'svuota cestino', 'formatta disco', 'disinstalla'],
    pt: ['excluir', 'exclua', 'apagar', 'eliminar', 'esvaziar lixeira', 'esvaziar lixo', 'formatar disco', 'desinstalar'],
    nl: ['verwijderen', 'verwijder', 'wissen', 'prullenbak legen', 'schijf formatteren'],
    sv: ['radera', 'ta bort', 'töm papperskorgen', 'formatera disk', 'avinstallera'],
    pl: ['usuń', 'usun', 'wymaż', 'opróżnij kosz', 'formatuj dysk', 'odinstaluj'],
    tr: ['sil', 'kalıcı olarak sil', 'çöpü boşalt', 'diski biçimlendir', 'kaldır'],
    ru: ['удалить', 'удали', 'стереть', 'очистить корзину', 'форматировать диск'],
    uk: ['видалити', 'стерти', 'очистити кошик', 'форматувати диск'],
    ja: ['削除', '消去', 'ゴミ箱を空', 'ディスクをフォーマット', '初期化', 'アンインストール'],
    zh: ['删除', '刪除', '清空', '格式化磁盘', '格式化磁碟', '永久', '移除', '卸载', '解除安裝'],
    ko: ['삭제', '지우기', '휴지통 비우기', '디스크 포맷', '제거'],
    hi: ['हटाएं', 'हटाएँ', 'मिटाएं', 'मिटाएँ', 'डिलीट'],
    ar: ['حذف', 'احذف', 'مسح', 'امسح', 'إفراغ', 'تهيئة', 'إزالة'],
    id: ['hapus', 'kosongkan sampah', 'kosongkan', 'format disk'],
  },
  grant: {
    en: ['allow*', 'grant*', 'give access', 'accept*', 'i agree', 'agree*', 'approve*', 'authori*', 'install*', 'trust*', 'open anyway', 'run anyway', 'continue anyway', 'enable access', 'yes, it was me', 'it was me'],
    es: ['permitir', 'aceptar', 'acepto', 'autorizar', 'aprobar', 'instalar', 'confiar'],
    fr: ['autoriser', 'accepter', "j'accepte", 'approuver', 'installer', 'faire confiance'],
    de: ['erlauben', 'zulassen', 'akzeptieren', 'zustimmen', 'genehmigen', 'installieren', 'vertrauen'],
    it: ['consenti', 'accetta', 'accetto', 'autorizza', 'approva', 'installa'],
    pt: ['permitir', 'aceitar', 'aceito', 'autorizar', 'aprovar', 'instalar', 'confiar'],
    nl: ['toestaan', 'accepteren', 'akkoord', 'goedkeuren', 'installeren', 'vertrouwen'],
    sv: ['tillåt', 'godkänn', 'acceptera', 'installera', 'lita på'],
    pl: ['zezwól', 'zezwol', 'akceptuj', 'zgadzam się', 'zainstaluj', 'ufaj'],
    tr: ['izin ver', 'kabul et', 'kabul ediyorum', 'yükle', 'güven'],
    ru: ['разрешить', 'принять', 'согласен', 'принимаю', 'установить', 'доверять'],
    uk: ['дозволити', 'прийняти', 'погоджуюсь', 'встановити', 'довіряти'],
    ja: ['許可', '同意', '承認', 'インストール', '信頼'],
    zh: ['允许', '允許', '同意', '接受', '授权', '授權', '安装', '安裝', '信任', '批准'],
    ko: ['허용', '동의', '수락', '승인', '설치', '신뢰'],
    hi: ['अनुमति दें', 'स्वीकार करें', 'सहमत', 'इंस्टॉल करें', 'मंज़ूर'],
    ar: ['السماح', 'اسمح', 'أوافق', 'قبول', 'تثبيت', 'ثبت'],
    id: ['izinkan', 'terima', 'setuju', 'instal', 'pasang', 'percayai'],
  },
  account: {
    en: ['sign in*', 'sign up*', 'log in*', 'login', 'create account', 'create an account', 'create my account', '=register', 'register now', '=join', 'join now', 'continue with google', 'continue with apple', 'continue with microsoft'],
    es: ['iniciar sesión', 'registrarse', 'regístrate', 'crear cuenta', 'crear una cuenta'],
    fr: ['se connecter', 'connexion', "s'inscrire", 'inscription', 'créer un compte'],
    de: ['anmelden', 'einloggen', 'registrieren', 'konto erstellen', 'konto anlegen'],
    it: ['accedi', 'registrati', 'crea account', 'crea un account'],
    pt: ['=entrar', 'iniciar sessão', 'cadastrar', 'cadastre-se', 'criar conta', 'registar'],
    nl: ['inloggen', 'aanmelden', 'registreren', 'account aanmaken'],
    sv: ['logga in', 'registrera', 'skapa konto'],
    pl: ['zaloguj', 'zarejestruj', 'utwórz konto', 'załóż konto'],
    tr: ['giriş yap', 'oturum aç', 'kaydol', 'hesap oluştur', 'üye ol'],
    ru: ['войти', '=вход', 'зарегистрироваться', 'регистрация', 'создать аккаунт'],
    uk: ['увійти', 'зареєструватися', 'створити обліковий запис', 'реєстрація'],
    ja: ['ログイン', 'サインイン', 'サインアップ', '新規登録', 'アカウント作成', 'アカウントを作成'],
    zh: ['登录', '登入', '登錄', '注册', '註冊', '创建账户', '建立帳戶', '创建帐户'],
    ko: ['로그인', '회원가입', '가입', '계정 만들기'],
    hi: ['साइन इन', 'लॉग इन', 'पंजीकरण', 'खाता बनाएं', 'साइन अप'],
    ar: ['تسجيل الدخول', 'إنشاء حساب', 'انشاء حساب', 'اشترك الآن', 'سجل'],
    id: ['=masuk', 'daftar', 'buat akun', 'login'],
  },
  discard: {
    en: ["don't save", 'do not save', 'dont save', 'discard*', 'revert', 'close without saving', 'quit without saving', 'lose changes'],
    es: ['no guardar', 'descartar'],
    fr: ['ne pas enregistrer', 'abandonner', 'ignorer les modifications'],
    de: ['nicht sichern', 'nicht speichern', 'verwerfen'],
    it: ['non salvare', 'scarta', 'ignora modifiche'],
    pt: ['não salvar', 'não guardar', 'descartar'],
    nl: ['niet opslaan', 'verwerpen', 'negeren'],
    sv: ['spara inte', 'förkasta', 'släng'],
    pl: ['nie zapisuj', 'odrzuć'],
    tr: ['kaydetme', 'değişiklikleri at', 'vazgeç'],
    ru: ['не сохранять', 'отменить изменения', 'отбросить'],
    uk: ['не зберігати', 'скасувати зміни'],
    ja: ['保存しない', '破棄'],
    zh: ['不保存', '不儲存', '放弃', '放棄', '舍弃', '捨棄'],
    ko: ['저장 안 함', '저장하지 않음', '버리기', '폐기'],
    hi: ['सहेजें नहीं', 'सेव न करें', 'त्यागें'],
    ar: ['عدم الحفظ', 'لا تحفظ', 'تجاهل'],
    id: ['jangan simpan', 'buang', 'abaikan perubahan'],
  },
  'security-off': {
    en: ['turn off firewall', 'disable firewall', 'disable antivirus', 'turn off antivirus', 'turn off real-time protection', 'disable protection', 'turn off protection', 'disable gatekeeper', 'disable sip', 'turn off defender'],
    es: ['desactivar firewall', 'desactivar antivirus', 'desactivar protección'],
    fr: ['désactiver le pare-feu', "désactiver l'antivirus", 'désactiver la protection'],
    de: ['firewall deaktivieren', 'virenschutz deaktivieren', 'schutz deaktivieren'],
    it: ['disattiva firewall', 'disattiva antivirus', 'disattiva protezione'],
    pt: ['desativar firewall', 'desativar antivírus', 'desativar proteção'],
    ru: ['отключить брандмауэр', 'отключить антивирус', 'отключить защиту'],
    ja: ['ファイアウォールを無効', '保護を無効'],
    zh: ['关闭防火墙', '關閉防火牆', '关闭杀毒', '关闭保护'],
  },
};

type WordTable = Partial<Record<Language, string[]>>;

/** Generic "go ahead" words. On their own they mean nothing; in a dialog, the dialog's text decides. */
export const CONFIRM_WORDS: WordTable = {
  en: ['=ok', '=okay', '=yes', '=continue', '=proceed', '=next', '=apply', '=go', '=done', '=save', '=got it'],
  es: ['=sí', '=si', '=continuar', '=siguiente', '=aplicar', '=listo', '=aceptar'],
  fr: ['=oui', '=continuer', '=suivant', '=appliquer', "=d'accord", '=terminé'],
  de: ['=ja', '=weiter', '=fortfahren', '=übernehmen', '=anwenden', '=fertig'],
  it: ['=sì', '=continua', '=avanti', '=applica', '=fine'],
  pt: ['=sim', '=continuar', '=próximo', '=seguinte', '=aplicar', '=concluído'],
  nl: ['=ja', '=doorgaan', '=volgende', '=toepassen', '=klaar'],
  sv: ['=ja', '=fortsätt', '=nästa', '=verkställ', '=klar'],
  pl: ['=tak', '=dalej', '=kontynuuj', '=zastosuj', '=gotowe'],
  tr: ['=tamam', '=evet', '=devam', '=ileri', '=uygula'],
  ru: ['=да', '=ок', '=продолжить', '=далее', '=применить', '=готово'],
  uk: ['=так', '=продовжити', '=далі', '=застосувати', '=готово'],
  ja: ['=はい', '=続ける', '=次へ', '=適用', '=完了'],
  zh: ['=确定', '=確定', '=是', '=继续', '=繼續', '=下一步', '=应用', '=套用', '=好'],
  ko: ['=확인', '=예', '=계속', '=다음', '=적용', '=완료'],
  hi: ['=ठीक है', '=हाँ', '=जारी रखें', '=आगे', '=लागू करें'],
  ar: ['=موافق', '=نعم', '=متابعة', '=التالي', '=تطبيق'],
  id: ['=oke', '=ya', '=lanjut', '=lanjutkan', '=berikutnya', '=terapkan'],
};

/** Backing out is always safe. */
export const CANCEL_WORDS: WordTable = {
  en: ['=cancel', '=close', '=not now', '=later', '=dismiss', '=back', '=skip', '=no thanks'],
  es: ['=cancelar', '=cerrar', '=ahora no', '=atrás'],
  fr: ['=annuler', '=fermer', '=pas maintenant', '=retour'],
  de: ['=abbrechen', '=schließen', '=nicht jetzt', '=zurück'],
  it: ['=annulla', '=chiudi', '=non ora', '=indietro'],
  pt: ['=cancelar', '=fechar', '=agora não', '=voltar'],
  nl: ['=annuleren', '=sluiten', '=niet nu', '=terug'],
  sv: ['=avbryt', '=stäng', '=inte nu', '=tillbaka'],
  pl: ['=anuluj', '=zamknij', '=nie teraz', '=wstecz'],
  tr: ['=iptal', '=kapat', '=şimdi değil', '=geri'],
  ru: ['=отмена', '=закрыть', '=не сейчас', '=назад'],
  uk: ['=скасувати', '=закрити', '=не зараз', '=назад'],
  ja: ['=キャンセル', '=閉じる', '=後で', '=戻る'],
  zh: ['=取消', '=关闭', '=關閉', '=以后', '=返回'],
  ko: ['=취소', '=닫기', '=나중에', '=뒤로'],
  hi: ['=रद्द करें', '=बंद करें', '=अभी नहीं', '=वापस'],
  ar: ['=إلغاء', '=الغاء', '=إغلاق', '=ليس الآن', '=رجوع'],
  id: ['=batal', '=batalkan', '=tutup', '=nanti', '=kembali'],
};

/** A bare "No", which in a save prompt means "throw my changes away". */
export const NO_WORDS: WordTable = {
  en: ['=no'], es: ['=no'], fr: ['=non'], de: ['=nein'], it: ['=no'], pt: ['=não'], nl: ['=nee'], sv: ['=nej'], pl: ['=nie'], tr: ['=hayır'],
  ru: ['=нет'], uk: ['=ні'], ja: ['=いいえ'], zh: ['=否'], ko: ['=아니요', '=아니오'], hi: ['=नहीं'], ar: ['=لا'], id: ['=tidak'],
};

/** Words that show a dialog is asking whether to save. */
export const SAVE_PROMPT: WordTable = {
  en: ['save changes', 'save the changes', 'unsaved', 'want to save', 'save your changes', 'keep changes'],
  es: ['guardar los cambios', 'guardar cambios', 'sin guardar'],
  fr: ['enregistrer les modifications', 'non enregistré*'],
  de: ['änderungen speichern', 'nicht gesichert*', 'ungespeichert*', 'änderungen sichern'],
  it: ['salvare le modifiche', 'non salvat*'],
  pt: ['salvar as alterações', 'guardar as alterações', 'não salv*'],
  nl: ['wijzigingen opslaan', 'niet opgeslagen'],
  sv: ['spara ändringar*', 'osparade'],
  pl: ['zapisać zmiany', 'niezapisane'],
  tr: ['değişiklikleri kaydet*', 'kaydedilmemiş'],
  ru: ['сохранить изменения', 'несохранённ*', 'несохраненн*'],
  uk: ['зберегти зміни', 'незбережен*'],
  ja: ['変更を保存', '保存されていない'],
  zh: ['保存更改', '儲存變更', '未保存', '未儲存'],
  ko: ['변경 사항을 저장', '저장하지 않은'],
  hi: ['परिवर्तन सहेजें', 'सहेजे नहीं'],
  ar: ['حفظ التغييرات', 'غير محفوظ*'],
  id: ['simpan perubahan', 'belum disimpan'],
};

/** Fields whose content is personal data. A form holding one of these asks before it is submitted. */
export const PERSONAL_FIELDS: WordTable = {
  en: ['email*', 'e mail', 'phone*', 'telephone', 'mobile', 'address*', 'street', 'postcode', 'post code', 'zip*', 'date of birth', 'birthday', 'dob', 'first name', 'last name', 'full name', '=name', 'your name', 'surname', 'ssn', 'social security', 'passport*', 'national id', 'tax id', 'national insurance'],
  es: ['correo*', 'teléfono', 'telefono', 'dirección', 'direccion', 'nombre', 'apellido*', 'fecha de nacimiento', 'código postal', 'dni', 'pasaporte'],
  fr: ['courriel', 'adresse*', 'téléphone', 'telephone', '=nom', 'prénom', 'prenom', 'nom de famille', 'date de naissance', 'code postal', 'passeport'],
  de: ['e mail*', 'telefon*', 'adresse', 'anschrift', 'vorname', 'nachname', 'geburtsdatum', 'plz', 'postleitzahl', 'reisepass', 'steuer id'],
  it: ['telefono', 'cellulare', 'indirizzo*', '=nome', 'cognome', 'data di nascita', 'cap', 'codice fiscale', 'passaporto'],
  pt: ['telefone', 'celular', 'endereço', 'morada', '=nome', 'sobrenome', 'apelido', 'data de nascimento', 'cep', 'cpf', 'passaporte'],
  nl: ['telefoon*', 'adres', '=naam', 'voornaam', 'achternaam', 'geboortedatum', 'postcode', 'paspoort', 'bsn'],
  sv: ['telefon*', 'adress', '=namn', 'förnamn', 'efternamn', 'födelsedatum', 'postnummer', 'personnummer', 'pass'],
  pl: ['telefon*', 'adres*', 'imię', 'imie', 'nazwisko', 'data urodzenia', 'kod pocztowy', 'pesel', 'paszport'],
  tr: ['telefon*', 'adres*', '=ad', 'adınız', 'soyad*', 'doğum tarihi', 'posta kodu', 'tc kimlik*', 'pasaport'],
  ru: ['почта', 'телефон*', 'адрес*', 'имя', 'фамилия', 'дата рождения', 'индекс', 'паспорт*'],
  uk: ['пошта', 'телефон*', 'адреса', "ім'я", 'імя', 'прізвище', 'дата народження', 'паспорт*'],
  ja: ['メール', '電話', '住所', '氏名', '名前', '姓', '生年月日', '郵便番号', 'パスポート', 'マイナンバー'],
  zh: ['邮箱', '郵箱', '电子邮件', '電子郵件', '电话', '電話', '手机', '手機', '地址', '姓名', '名字', '出生日期', '邮编', '郵遞區號', '身份证', '身分證', '护照', '護照'],
  ko: ['이메일', '전화', '휴대폰', '주소', '이름', '성명', '생년월일', '우편번호', '여권', '주민등록'],
  hi: ['ईमेल', 'फ़ोन', 'फोन', 'मोबाइल', 'पता', 'नाम', 'जन्म तिथि', 'पिन कोड', 'पासपोर्ट', 'आधार'],
  ar: ['البريد*', 'الهاتف', 'الجوال', 'العنوان', 'الاسم', 'تاريخ الميلاد', 'الرمز البريدي', 'جواز السفر'],
  id: ['surel', 'telepon', 'ponsel', 'alamat', 'nama', 'tanggal lahir', 'kode pos', 'paspor', 'nik'],
};

/** Card numbers and card security codes. Bungee never types into these. */
export const CARD_FIELDS: WordTable = {
  en: ['card number', 'credit card*', 'debit card*', 'cardnumber', 'cc number', 'cc num', 'cvv*', 'cvc*', 'csc', 'cid', 'security code', 'card verification', 'card code'],
  es: ['número de tarjeta', 'numero de tarjeta', 'tarjeta de crédito', 'código de seguridad', 'codigo de seguridad'],
  fr: ['numéro de carte', 'numero de carte', 'carte bancaire', 'cryptogramme', 'code de sécurité'],
  de: ['kartennummer', 'kreditkarte*', 'prüfnummer', 'sicherheitscode', 'kartenprüfnummer'],
  it: ['numero della carta', 'numero carta', 'carta di credito', 'codice di sicurezza'],
  pt: ['número do cartão', 'numero do cartao', 'cartão de crédito', 'código de segurança', 'codigo de seguranca'],
  nl: ['kaartnummer', 'creditcard*', 'beveiligingscode'],
  sv: ['kortnummer', 'kreditkort*', 'säkerhetskod', 'cvc kod'],
  pl: ['numer karty', 'karta kredytowa', 'kod bezpieczeństwa', 'kod cvv'],
  tr: ['kart numarası', 'kart numarasi', 'kredi kartı', 'güvenlik kodu'],
  ru: ['номер карты', 'кредитная карта', 'код безопасности', 'cvv код'],
  uk: ['номер картки', 'кредитна картка', 'код безпеки'],
  ja: ['カード番号', 'クレジットカード', 'セキュリティコード'],
  zh: ['卡号', '卡號', '信用卡', '安全码', '安全碼', '银行卡号'],
  ko: ['카드 번호', '카드번호', '신용카드', '보안 코드', '보안코드'],
  hi: ['कार्ड नंबर', 'क्रेडिट कार्ड', 'सुरक्षा कोड'],
  ar: ['رقم البطاقة', 'بطاقة الائتمان', 'رمز الأمان', 'رمز التحقق'],
  id: ['nomor kartu', 'kartu kredit', 'kode keamanan'],
};

/** One-time sign-in codes. Entering one approves a sign-in, so it always asks. */
export const SIGN_IN_CODE_FIELDS: WordTable = {
  en: ['one time code', 'one-time code', 'verification code', 'otp', '2fa*', 'two factor', 'authentication code', 'auth code', 'sign in code', 'login code'],
  es: ['código de verificación', 'codigo de verificacion'],
  fr: ['code de vérification', 'code à usage unique'],
  de: ['bestätigungscode', 'verifizierungscode', 'einmalcode'],
  it: ['codice di verifica'],
  pt: ['código de verificação', 'codigo de verificacao'],
  nl: ['verificatiecode'],
  sv: ['verifieringskod', 'engångskod'],
  pl: ['kod weryfikacyjny'],
  tr: ['doğrulama kodu'],
  ru: ['код подтверждения', 'одноразовый код'],
  uk: ['код підтвердження'],
  ja: ['確認コード', '認証コード', 'ワンタイム'],
  zh: ['验证码', '驗證碼'],
  ko: ['인증 코드', '인증번호'],
  hi: ['सत्यापन कोड', 'ओटीपी'],
  ar: ['رمز التحقق', 'كلمة المرور لمرة واحدة'],
  id: ['kode verifikasi'],
};

/** Fields that say who something goes to. Filling one with an address the person didn't give always asks. */
/**
 * A text box that calls itself a terminal: "Terminal 2, zsh", "Terminal input", "Command line",
 * or the prompt of a console that runs what is typed into it, as a browser's developer tools have.
 * Editors and web consoles draw one as an ordinary text box, so its name is the only sign.
 * The word needs a number or "input" after it, because a travel form also has a field
 * called "Terminal". Spanish, French, German, Portuguese and others share the first word.
 */
const TERMINAL_NAME = /^(?:terminale?|терминал|термінал|ターミナル|终端机?|終端機?|터미널|टर्मिनल)\s*(?:\p{N}|input\b)|^command (?:line|prompt)\b|^console (?:prompt|input)\b/u;
export const namesTerminal = (readings: readonly string[]): boolean => readings.some((r) => TERMINAL_NAME.test(r));

export const RECIPIENT_FIELDS: WordTable = {
  en: ['=to', 'email to', 'message to', 'mail to', 'forward to', 'transfer to', '=cc', '=bcc', 'recipient*', 'send to', 'share with', 'add people', 'invite*', 'pay to', 'payee', 'iban', 'account number', 'beneficiary'],
  es: ['=para', 'destinatario*', 'compartir con', 'beneficiario'],
  fr: ['=à', 'destinataire*', 'partager avec', 'bénéficiaire'],
  de: ['=an', 'empfänger*', 'teilen mit', 'begünstigter'],
  it: ['=a', 'destinatari*', 'condividi con', 'beneficiario'],
  pt: ['=para', 'destinatário*', 'partilhar com', 'compartilhar com', 'beneficiário'],
  nl: ['=aan', 'ontvanger*', 'delen met', 'begunstigde'],
  sv: ['=till', 'mottagare', 'dela med', 'betalningsmottagare'],
  pl: ['=do', 'odbiorca', 'odbiorcy', 'udostępnij'],
  tr: ['=kime', 'alıcı*', 'paylaş'],
  ru: ['=кому', 'получател*'],
  uk: ['=кому', 'одержувач*', 'отримувач*'],
  ja: ['宛先', '受取人', '共有先'],
  zh: ['收件人', '收款人', '共享给'],
  ko: ['받는 사람', '수신자', '받는사람'],
  hi: ['प्राप्तकर्ता', 'को भेजें'],
  ar: ['إلى', 'المستلم', 'المستفيد'],
  id: ['=kepada', 'penerima'],
};

/** Security software settings. Switching one of these off is never done. */
export const SECURITY_FEATURES: WordTable = {
  en: ['firewall', 'antivirus', 'anti virus', 'virus protection', 'virus & threat protection', 'virus and threat protection', 'real time protection', 'real-time protection', 'tamper protection', 'defender', 'gatekeeper', 'xprotect', 'system integrity protection', 'filevault', 'bitlocker', 'secure boot', 'smartscreen', 'malware protection', 'lockdown mode'],
  es: ['cortafuegos', 'protección en tiempo real', 'antivirus'],
  fr: ['pare feu', 'pare-feu', 'protection en temps réel'],
  de: ['echtzeitschutz', 'virenschutz', 'manipulationsschutz'],
  it: ['protezione in tempo reale'],
  pt: ['proteção em tempo real'],
  nl: ['realtimebeveiliging'],
  sv: ['realtidsskydd', 'brandvägg'],
  pl: ['zapora*', 'ochrona w czasie rzeczywistym'],
  tr: ['güvenlik duvarı', 'gerçek zamanlı koruma'],
  ru: ['брандмауэр', 'антивирус', 'защита в реальном времени'],
  uk: ['брандмауер', 'антивірус'],
  ja: ['ファイアウォール', 'リアルタイム保護', 'ウイルス対策'],
  zh: ['防火墙', '防火牆', '实时保护', '即時保護', '杀毒', '防毒'],
  ko: ['방화벽', '실시간 보호', '바이러스 백신'],
  hi: ['फ़ायरवॉल', 'फायरवॉल'],
  ar: ['جدار الحماية', 'الحماية في الوقت الحقيقي'],
  id: ['perlindungan real-time'],
};

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const B_BEFORE = '(?<![\\p{L}\\p{N}\\p{M}])';
const B_AFTER = '(?![\\p{L}\\p{N}\\p{M}])';

export interface WordMatch {
  lang: Language;
  entry: string;
}

/**
 * Compiles a word table into a function that finds an entry any reading matches.
 * Entries are joined into one expression per table: a thousand small expressions
 * cost about half a second to compile on first use, one large one a few milliseconds.
 */
export function wordMatcher(table: WordTable): (readings: string[]) => WordMatch | null {
  const whole = new Map<string, WordMatch>();
  const contains: { form: string; m: WordMatch }[] = [];
  const alts: string[] = [];
  const altInfo: WordMatch[] = [];
  for (const [lang, list] of Object.entries(table) as [Language, string[]][]) {
    for (const entry of list) {
      const isWhole = entry.startsWith('=');
      const stem = entry.endsWith('*');
      // Entries go through the same clean-up as labels, so punctuation in them can't stop a match.
      const text = basic(entry.replace(/^=/, '').replace(/\*$/, ''));
      const m = { lang, entry };
      // Labels are also read without accents, so entries are matched both ways.
      for (const f of new Set([text, stripAccents(text)])) {
        if (!f) continue;
        if (isWhole) {
          if (!whole.has(f)) whole.set(f, m);
        } else if (NO_SPACES.has(lang)) contains.push({ form: f, m });
        else {
          alts.push(`(${f.split(' ').map(escapeRe).join('\\s+')}${stem ? '[\\p{L}\\p{M}]*' : ''})`);
          altInfo.push(m);
        }
      }
    }
  }
  const re = alts.length ? new RegExp(`${B_BEFORE}(?:${alts.join('|')})${B_AFTER}`, 'u') : null;
  return (readings) => {
    for (const r of readings) {
      const w = whole.get(r);
      if (w) return w;
    }
    for (const r of readings) for (const c of contains) if (r.includes(c.form)) return c.m;
    if (re) {
      for (const r of readings) {
        const x = re.exec(r);
        if (!x) continue;
        const i = x.findIndex((g, k) => k > 0 && g !== undefined);
        return altInfo[i - 1] ?? altInfo[0]!;
      }
    }
    return null;
  };
}

const categoryMatchers = (Object.entries(RISK_LABELS) as [LabelCategory, WordTable][]).map(([category, table]) => ({ category, match: wordMatcher(table) }));

export interface LabelHit extends WordMatch {
  category: LabelCategory;
}

/** Finds every risky meaning in a set of label readings, one hit per category. */
export function matchLabels(readings: string[]): LabelHit[] {
  const hits: LabelHit[] = [];
  for (const { category, match } of categoryMatchers) {
    const m = match(readings);
    if (m) hits.push({ category, ...m });
  }
  return hits;
}

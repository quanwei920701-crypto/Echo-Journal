/**
 * Language-specific stopword tables for offline BM25 topic similarity.
 * Kept under src/i18n/ so language resources remain centralized and pass check:i18n.
 */

export const EN_STOPWORDS = new Set([
  "about", "above", "after", "again", "against", "all", "almost", "already", "also", "always",
  "among", "and", "another", "any", "anyone", "anything", "anyway", "anywhere", "are", "aren",
  "arent", "around", "away", "back", "because", "been", "before", "being", "below", "between",
  "both", "but", "came", "can", "cannot", "cant", "come", "could", "couldn", "couldnt", "day",
  "days", "did", "didn", "didnt", "does", "doesn", "doesnt", "doing", "don", "done", "dont",
  "down", "during", "each", "either", "else", "enough", "even", "ever", "every", "everyone",
  "everything", "everywhere", "feel", "feeling", "felt", "few", "first", "for", "from",
  "further", "get", "getting", "got", "had", "hadn", "hadnt", "has", "hasn", "hasnt", "have",
  "haven", "havent", "having", "her", "here", "hers", "herself", "him", "himself", "his",
  "how", "into", "isn", "isnt", "its", "itself", "just", "keep", "know", "last", "later",
  "less", "let", "lets", "like", "little", "long", "lot", "lots", "made", "make", "many",
  "may", "maybe", "might", "more", "most", "much", "must", "mustn", "mustnt", "myself", "need",
  "neither", "never", "next", "night", "nobody", "none", "nor", "not", "nothing", "now",
  "nowhere", "off", "often", "okay", "once", "one", "only", "onto", "other", "otherwise",
  "our", "ours", "ourselves", "out", "over", "own", "part", "people", "per", "pretty", "put",
  "quite", "rather", "really", "right", "said", "same", "saw", "say", "see", "seem", "seemed",
  "shall", "she", "should", "shouldn", "shouldnt", "since", "some", "somebody", "somehow",
  "someone", "something", "sometimes", "somewhere", "still", "such", "sure", "take", "than",
  "that", "thats", "the", "their", "theirs", "them", "themselves", "then", "there", "theres",
  "these", "they", "theyll", "theyre", "theyve", "thing", "things", "think", "this", "those",
  "though", "thought", "through", "thus", "time", "today", "together", "tomorrow", "too",
  "took", "toward", "tried", "try", "two", "under", "until", "upon", "use", "used", "using",
  "very", "want", "wanted", "was", "wasn", "wasnt", "way", "well", "went", "were", "weren",
  "werent", "what", "whats", "when", "where", "whereas", "wherever", "whether", "which",
  "whichever", "while", "who", "whoever", "whom", "whose", "why", "will", "with", "within",
  "without", "won", "wont", "would", "wouldn", "wouldnt", "year", "years", "yes", "yesterday",
  "yet", "you", "youll", "your", "youre", "yours", "yourself", "youve",
]);

export const ZH_STOP_CHARS = new Set(Array.from(
  "的了在是我有和就不也都很太挺更最又再还已要会能可但却因所如若虽然并且或比向于把被给让从到对为之吗呢吧啊呀啦嘛这那个们着过得地",
));

export const ZH_STOPWORDS = new Set([
  "今天", "昨天", "明天", "早上", "上午", "中午", "下午", "晚上", "夜晚", "凌晨",
  "时候", "时间", "感觉", "觉得", "一下", "一点", "一些", "一样", "一直", "一起",
  "东西", "事情", "自己", "开始", "结束", "现在", "然后", "以后", "以前", "之后",
  "之前", "因为", "所以", "但是", "不过", "虽然", "如果", "没有", "已经", "可以",
  "可能", "应该", "需要", "知道", "看到", "听到", "还是", "只是", "其实", "真的",
  "非常", "特别", "有点", "比较", "突然", "终于", "什么", "怎么", "为什么", "多少",
  "那么", "这样", "那样", "这里", "那里", "大家", "别人", "其他", "或者", "而且",
  "于是", "接着", "后来", "最近", "刚才", "马上", "依然", "仍然", "就是", "不是",
  "不会", "不能", "不想", "不要", "好像", "似乎", "大概", "差不多", "一切",
  "每天", "前天", "这周", "本周", "上周", "下周", "今年", "去年",
]);

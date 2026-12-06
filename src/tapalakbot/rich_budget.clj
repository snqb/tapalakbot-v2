(ns tapalakbot.rich-budget
  "Measure the actual escaped Rich HTML. Counting every opening element also
   counts inline formatting and cells, a conservative upper bound on blocks."
  (:import [java.nio.charset StandardCharsets]))

(def limit [32767 499])

(defn cost [^String html]
  [(alength (.getBytes html StandardCharsets/UTF_8))
   (count (re-seq #"<[a-zA-Z]" html))])

(defn minus [[bytes tags] [used-bytes used-tags]]
  [(- bytes used-bytes) (- tags used-tags)])

(defn fits? [[bytes tags] [used-bytes used-tags]]
  (and (<= used-bytes bytes) (<= used-tags tags)))
